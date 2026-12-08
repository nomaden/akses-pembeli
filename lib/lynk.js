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
//      x-webhook-timestamp / webhook-timestamp / x-lynk-timestamp / x-timestamp)
//   C. HMAC atas "{webhook-id}.{timestamp}.{raw body}" (Standard Webhooks;
//      nilai diawali "v1," + base64)
//   D. Nilai "v1," + base64 dari HMAC raw body.
// TIDAK ada pengecekan kesegaran timestamp: lynk.id mengirim ulang pengiriman
// lama dengan timestamp aslinya, jadi timestamp basi itu normal.
// Kalau semua gagal, kembalikan juga cuplikan nilai yang diterima (20 karakter
// pertama + panjang) agar format aslinya bisa dibaca dari respons 401 di
// Webhook History lynk.id — cuplikan HMAC bukan kunci, jadi aman ditampilkan.
// Mengembalikan:
//   { status: 'verified', method, got, timestamp } -> tanda tangan cocok
//   { status: 'no-header', got, timestamp }        -> tidak ada header sama sekali
//   { status: 'mismatch', tried, got, timestamp }  -> ada header, tapi tidak cocok
function verifySignature(rawBody, headers, merchantKey) {
  const get = (name) => headers[name] || headers[name.toLowerCase()];
  const candidates = [
    'x-lynk-signature',
    'x-signature',
    'x-lynk-hmac',
    'x-webhook-signature',
    'x-webhook-signature-v2',
    'webhook-signature',
    'x-hub-signature-256',
  ].map((h) => ({ header: h, value: get(h) })).filter((c) => c.value);

  const got = candidates.map((c) => ({
    header: c.header,
    preview: String(c.value).slice(0, 20),
    length: String(c.value).length,
  }));
  const ts = ['x-webhook-timestamp', 'webhook-timestamp', 'x-lynk-timestamp', 'x-timestamp']
    .map((h) => get(h)).find(Boolean) || null;
  const wid = ['webhook-id', 'x-webhook-id']
    .map((h) => get(h)).find(Boolean) || null;

  if (candidates.length === 0) return { status: 'no-header', got, timestamp: ts };
  if (!merchantKey) return { status: 'no-key-configured', got, timestamp: ts };

  const hmac = (input) => ({
    hex: crypto.createHmac('sha256', merchantKey).update(input).digest('hex'),
    b64: crypto.createHmac('sha256', merchantKey).update(input).digest('base64'),
  });
  const raw = hmac(rawBody);
  const strip = (v) => String(v).replace(/^sha256=/, '').replace(/^v1,/, '').trim();

  for (const c of candidates) {
    const v = strip(c.value);
    // A. HMAC atas raw body.
    if (timingSafeEqual(v, raw.hex) || timingSafeEqual(v, raw.b64) || timingSafeEqual(v, `sha256=${raw.hex}`)) {
      return { status: 'verified', method: `${c.header} (HMAC-SHA256 raw body)`, got, timestamp: ts };
    }
    // B. HMAC atas "{timestamp}.{raw body}".
    if (ts) {
      const t = hmac(`${ts}.${rawBody}`);
      if (timingSafeEqual(v, t.hex) || timingSafeEqual(v, t.b64) || timingSafeEqual(v, `sha256=${t.hex}`)) {
        return { status: 'verified', method: `${c.header} (HMAC-SHA256 timestamp.body)`, got, timestamp: ts };
      }
    }
    // C. HMAC atas "{webhook-id}.{timestamp}.{raw body}" (Standard Webhooks).
    if (ts && wid) {
      const s = hmac(`${wid}.${ts}.${rawBody}`);
      if (timingSafeEqual(v, s.b64) || timingSafeEqual(v, s.hex)) {
        return { status: 'verified', method: `${c.header} (HMAC-SHA256 id.timestamp.body)`, got, timestamp: ts };
      }
    }
  }
  return { status: 'mismatch', tried: candidates.map((c) => c.header), got, timestamp: ts };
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
