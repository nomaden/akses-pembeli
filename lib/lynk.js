'use strict';
// Normalisasi + verifikasi webhook lynk.id.
//
// FAKTA YANG SUDAH DIVERIFIKASI (dua sumber independen: FAQ tixi.digital
// dan dokumentasi Konektor.id, diakses 2026-12-07):
//  - lynk.id punya webhook pembayaran sukses: Settings > Integrations > Webhook.
//  - Satu alamat webhook per akun; setelah URL disimpan, lynk.id menampilkan
//    Merchant Key di halaman yang sama; ada tombol "Test URL" + halaman
//    "Webhook History".
//  - Hanya pembayaran sukses yang dikirim (trigger "Pembayaran diterima").
//  - Payload membawa: nama pembeli, nomor WhatsApp, EMAIL, produk, total,
//    dan order_id.
// YANG BELUM TERDOKUMENTASI PUBLIK (jujur dicatat, bukan ditebak):
//  - Nama field JSON persisnya dan skema tanda tangan Merchant Key.
//    Karena itu kode di bawah TOLERAN terhadap bentuk payload (mencari field
//    berdasarkan pola nama, bukan path kaku) dan mencatat payload mentah
//    (tanpa Merchant Key) ke log agar bentuk aslinya bisa dilihat dari
//    pengiriman pertama, lalu pengetatan bisa dilakukan.
//    JANGAN pernah mengklaim bentuk payload sudah pasti sebelum ada satu
//    pengiriman nyata yang tercatat di log.

const crypto = require('crypto');
const { matchProduct } = require('./products');

// ---- baca body mentah (diperlukan untuk verifikasi tanda tangan) ----
function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// ---- verifikasi tanda tangan Merchant Key ----
// Skema persis lynk.id TIDAK terdokumentasi publik, jadi kode mencoba semua
// skema HMAC-SHA256 yang umum dipakai webhook — semuanya tetap dikunci oleh
// Merchant Key (tanpa kunci yang benar, tidak ada yang lolos):
//   A. HMAC atas raw body (hex / base64 / "sha256=" + hex)
//   B. HMAC atas "{timestamp}.{raw body}" (gaya Stripe; timestamp dicari di
//      header apa pun yang namanya mengandung "timestamp")
//   C. HMAC atas "{webhook-id}.{timestamp}.{raw body}" (Standard Webhooks;
//      nilai diawali "v1," + base64)
//   D. Nilai "v1," + base64 dari HMAC raw body.
// Varian kunci yang dicoba (kunci yang sama, beda enkoding — tidak melemahkan
// keamanan): kunci apa adanya (di-trim, karena paste dari HP bisa membawa
// spasi), kunci hasil decode base64, dan kunci hasil decode hex.
// TIDAK ada pengecekan kesegaran timestamp: lynk.id mengirim ulang pengiriman
// lama dengan timestamp aslinya, jadi timestamp basi itu normal.
// Kalau semua gagal, kembalikan diagnostik FLAT (skalar saja, bukan array /
// objek bersarang) agar tampil utuh di dialog Detail lynk.id: nama header
// tanda tangan, 20 karakter pertama nilainya, panjangnya, header timestamp
// apa pun yang ada, dan semua nama header yang diterima. Nilai-nilai ini
// bukan kunci, jadi aman ditampilkan.
// Mengembalikan:
//   { status: 'verified', method, diag }      -> tanda tangan cocok
//   { status: 'no-header', diag }             -> tidak ada header sama sekali
//   { status: 'mismatch', tried, diag }       -> ada header, tapi tidak cocok
function verifySignature(rawBody, headers, merchantKey, order) {
  const get = (name) => headers[name] || headers[name.toLowerCase()];
  const headerNames = Object.keys(headers);
  const tsEntry = headerNames
    .map((n) => [n, headers[n]])
    .find(([n]) => n.toLowerCase().includes('timestamp'));
  const ts = tsEntry ? String(tsEntry[1]) : null;
  const tsHeader = tsEntry ? tsEntry[0] : null;
  const widEntry = headerNames
    .map((n) => [n, headers[n]])
    .find(([n]) => n.toLowerCase().includes('webhook-id'));
  const wid = widEntry ? String(widEntry[1]) : null;

  const candidates = [
    'x-lynk-signature-v2',
    'x-lynk-signature',
    'x-signature',
    'x-lynk-hmac',
    'x-webhook-signature',
    'x-webhook-signature-v2',
    'webhook-signature',
    'x-hub-signature-256',
  ].map((h) => ({ header: h, value: get(h) })).filter((c) => c.value);

  const first = candidates[0] || null;
  const diag = {
    sigHeader: first ? first.header : null,
    sigPreview: first ? String(first.value).slice(0, 20) : null,
    sigLen: first ? String(first.value).length : 0,
    tsHeader,
    ts,
    headers: headerNames.join(','),
    amount: order && order.grandTotal != null ? order.grandTotal : null,
    ref_id: order && order.orderId ? order.orderId : null,
    message_id: order && order.messageId ? order.messageId : null,
  };

  if (candidates.length === 0) return { status: 'no-header', diag };
  if (!merchantKey) return { status: 'no-key-configured', diag };

  const key = String(merchantKey).trim();
  const keyVariants = [key];
  try {
    const b64 = Buffer.from(key, 'base64');
    if (b64.length >= 8 && b64.toString('base64').replace(/=+$/, '') === key.replace(/=+$/, '')) {
      keyVariants.push(b64);
    }
  } catch { /* bukan base64 */ }
  if (/^[0-9a-fA-F]{32,}$/.test(key) && key.length % 2 === 0) {
    try { keyVariants.push(Buffer.from(key, 'hex')); } catch { /* bukan hex */ }
  }

  const strip = (v) => String(v).replace(/^sha256=/, '').replace(/^v1,/, '').trim();

  // 0. Skema RESMI lynk.id (dokumentasi Postman "Lynk Webhook",
  //    https://documenter.getpostman.com/view/43601478/2sBXc8o3kn, dibaca
  //    2026-12-08): SHA-256 BIASA (bukan HMAC) atas string
  //    amount + refId + message_id + merchantKey, hasil hex dibandingkan
  //    dengan X-Lynk-Signature. amount = grandTotal sebagai string.
  //    Dicoba dulu sebelum semua skema HMAC — inilah yang dipakai lynk.id,
  //    dan menjelaskan kenapa semua tebakan HMAC gagal.
  if (order && order.orderId && order.grandTotal != null) {
    const gt = order.grandTotal;
    const amounts = [...new Set([String(gt), Number(gt).toFixed(2)])];
    const msgIds = [...new Set([order.messageId || '', order.orderId])];
    for (const amt of amounts) {
      for (const mid of msgIds) {
        const calc = crypto.createHash('sha256').update(`${amt}${order.orderId}${mid}${key}`).digest('hex');
        for (const c of candidates) {
          if (timingSafeEqual(strip(c.value), calc)) {
            return { status: 'verified', method: `${c.header} (SHA256 amount+refId+message_id+key, documented)`, diag };
          }
        }
      }
    }
  }

  for (const k of keyVariants) {
    const hmac = (input) => ({
      hex: crypto.createHmac('sha256', k).update(input).digest('hex'),
      b64: crypto.createHmac('sha256', k).update(input).digest('base64'),
    });
    const inputs = [{ label: 'raw body', value: rawBody }];
    if (ts) inputs.push({ label: 'timestamp.body', value: `${ts}.${rawBody}` });
    if (ts && wid) inputs.push({ label: 'id.timestamp.body', value: `${wid}.${ts}.${rawBody}` });
    for (const c of candidates) {
      const v = strip(c.value);
      for (const inp of inputs) {
        const h = hmac(inp.value);
        if (timingSafeEqual(v, h.hex) || timingSafeEqual(v, h.b64) || timingSafeEqual(v, `sha256=${h.hex}`)) {
          return { status: 'verified', method: `${c.header} (HMAC-SHA256 ${inp.label})`, diag };
        }
      }
    }
  }
  return { status: 'mismatch', tried: candidates.map((c) => c.header), diag };
}

function timingSafeEqual(a, b) {
  try {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

// ---- ekstraksi field dari payload yang bentuknya belum pasti ----
// Berjalan rekursif ke seluruh JSON dan mengambil nilai berdasarkan pola
// nama key. Prioritas: key yang paling spesifik dulu.
const FIELD_PATTERNS = [
  { field: 'email', re: /^(customer_?email|buyer_?email|email|e-mail)$/i },
  { field: 'productText', re: /^(product_?name|product_?title|product|item_?name|item|title)$/i },
  { field: 'productUrl', re: /^(product_?url|product_?link|url)$/i },
  { field: 'orderId', re: /^(order_?id|order_?ref(erence)?|ref_?id|invoice(_?id|_?no|_?number)?|trx_?id|transaction_?id|reference(_?id|_?no)?|payment_?id)$/i },
  { field: 'total', re: /^(total(_?amount|_?price)?|amount|gross_?amount|price|total_?bayar)$/i },
  { field: 'grandTotal', re: /^(grand_?total)$/i },
  { field: 'messageId', re: /^(message_?id|messageId)$/i },
  { field: 'name', re: /^(customer_?name|buyer_?name|name|full_?name|customer)$/i },
  { field: 'phone', re: /^(phone|whatsapp|wa(_?number)?|customer_?phone|buyer_?phone|no_?hp|phone_?number)$/i },
];

function extractOrder(payload) {
  const found = {};
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    for (const [key, value] of Object.entries(node)) {
      if (value && typeof value === 'object') { walk(value); continue; }
      if (value === null || value === undefined || value === '') continue;
      for (const p of FIELD_PATTERNS) {
        if (!(p.field in found) && p.re.test(key)) found[p.field] = value;
      }
    }
  };
  walk(payload);

  const email = typeof found.email === 'string' ? found.email.trim() : null;
  const productText = [found.productText, found.productUrl].filter(Boolean).join(' ');
  const product = matchProduct(productText) || matchProduct(found.productText || '') || null;
  const orderId = found.orderId != null ? String(found.orderId) : null;
  return {
    email: email && email.includes('@') ? email : null,
    product,
    productText: productText || null,
    orderId,
    total: found.total != null ? Number(String(found.total).replace(/[^0-9]/g, '')) || null : null,
    grandTotal: found.grandTotal != null ? String(found.grandTotal) : null,
    messageId: found.messageId != null ? String(found.messageId) : null,
    name: found.name != null ? String(found.name) : null,
    phone: found.phone != null ? String(found.phone) : null,
  };
}

// Ping "Test URL" dari lynk.id tidak membawa data order — kenali agar tidak
// dianggap pembelian dan tidak menerbitkan token.
function looksLikeTestPing(order) {
  return !order.email && !order.orderId && !order.product;
}

module.exports = { readRawBody, verifySignature, extractOrder, looksLikeTestPing };
