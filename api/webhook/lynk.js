'use strict';
// POST /api/webhook/lynk — menerima notifikasi pembayaran sukses dari lynk.id,
// menerbitkan token unik, lalu mengirim linknya ke email pembeli (Resend).
//
// Alur:
//   1. Baca body mentah -> verifikasi tanda tangan Merchant Key (bila ada headernya).
//   2. Ping "Test URL" (tanpa data order) -> jawab 200, tanpa token.
//   3. Ekstrak email + produk + order_id dari payload (toleran bentuk).
//   4. Idempotensi: order_id yang sama tidak menerbitkan token kedua.
//   5. Terbitkan token -> kirim email -> tandai emailSent.
//   6. Selalu jawab 200 secepatnya; kegagalan email TIDAK membuat webhook
//      gagal (link tetap bisa dikirim ulang dari /admin).
const { readRawBody, verifySignature, extractOrder, looksLikeTestPing } = require('../../lib/lynk');
const { getProduct } = require('../../lib/products');
const { issueToken, buildLink } = require('../../lib/tokens');
const { sendAccessEmail } = require('../../lib/mail');
const { getStore } = require('../../lib/store');

function baseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'method_not_allowed' }));
    return;
  }
  try {
    const raw = await readRawBody(req);
    const payload = JSON.parse(raw.toString('utf8') || '{}');

    // 1. Verifikasi pengirim (best-effort: skema persis lynk.id tidak
    //    terdokumentasi publik — lihat lib/lynk.js + README).
    const sig = verifySignature(raw, req.headers, process.env.LYNK_MERCHANT_KEY);
    if (sig.status === 'mismatch') {
      const d = sig.diag || {};
      console.log(JSON.stringify({ webhook: 'rejected', reason: 'signature_mismatch', tried: sig.tried, diag: d }));
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: false, error: 'bad_signature',
        sig_header: d.sigHeader || null,
        sig_preview: d.sigPreview || null,
        sig_len: d.sigLen || 0,
        ts_header: d.tsHeader || null,
        ts: d.ts || null,
        headers: d.headers || '',
      }));
      return;
    }

    // 2. Ping test dari tombol "Test URL" di lynk.id.
    const order = extractOrder(payload);
    if (looksLikeTestPing(order)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, test: true }));
      return;
    }

    // 3. Data tidak lengkap -> catat + jawab 200 (jangan sampai lynk.id
    //    retry tanpa henti), admin bisa menindaklanjuti dari log.
    if (!order.email || !order.product) {
      console.log(JSON.stringify({
        webhook: 'unprocessable', signature: sig.status, order,
        rawKeys: Object.keys(payload).slice(0, 30),
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'missing_email_or_product', signature: sig.status }));
      return;
    }

    // 4. Idempotensi per order_id.
    const { record, created } = await issueToken({
      email: order.email, product: order.product, orderId: order.orderId, source: 'webhook',
    });
    record.signature = sig.status === 'verified' ? 'verified' : 'none';
    const link = buildLink(baseUrl(req), order.product, record.token);

    // 5. Kirim email (jangan gagalkan webhook kalau email gagal).
    let mail = { ok: false, skipped: true };
    if (created) {
      const product = getProduct(order.product);
      mail = await sendAccessEmail({
        to: order.email, name: order.name, productName: product.name,
        link, price: product.price,
      });
      if (mail.ok) {
        record.emailSent = true;
        record.emailSentAt = Date.now();
        await getStore().saveToken(record);
      }
    }
    console.log(JSON.stringify({
      webhook: 'processed', orderId: order.orderId, email: order.email,
      product: order.product, created, mailOk: mail.ok, mailError: mail.error || null,
      signature: sig.status,
    }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, created, emailSent: mail.ok }));
  } catch (err) {
    console.error('webhook error:', err);
    // Tetap 200 agar lynk.id tidak retry membabi-buta; error tercatat di log.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'internal' }));
  }
};
