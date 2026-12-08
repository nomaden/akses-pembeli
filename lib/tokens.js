'use strict';
// Token akses: 256-bit acak (32 byte -> base64url, 43 karakter).
// Tidak bisa ditebak, tidak mengandung info pembeli, dan unik per pembelian.
const crypto = require('crypto');
const { getStore } = require('./store');

function newToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function buildLink(baseUrl, product, token) {
  const base = String(baseUrl || '').replace(/\/$/, '');
  return `${base}/${product}?k=${token}`;
}

// Normalisasi nomor HP ke format internasional tanpa '+':
// '0895...' -> '62895...', '+62...' -> '62...', '62895...' tetap.
function normPhone(p) {
  if (!p) return null;
  const d = String(p).replace(/[^0-9]/g, '');
  if (!d) return null;
  return d.startsWith('0') ? '62' + d.slice(1) : d;
}

// Terbitkan token baru untuk satu (email, produk). Satu pembelian = satu token.
// orderId dipakai untuk idempotensi webhook: order yang sama tidak boleh
// menerbitkan token kedua. phone (nomor WA pembeli, bila ada) disimpan di
// record agar panel admin bisa kirim link lewat WhatsApp.
async function issueToken({ email, product, orderId = null, source = 'manual', phone = null }) {
  const store = getStore();
  if (orderId) {
    const existing = await store.getByOrder(orderId);
    if (existing) return { record: existing, created: false };
  }
  const record = {
    token: newToken(),
    email: String(email).toLowerCase().trim(),
    product,
    orderId,
    phone: normPhone(phone),
    createdAt: Date.now(),
    revoked: false,
    revokedAt: null,
    emailSent: false,
    emailSentAt: null,
    source,
    signature: 'unverified', // diisi 'verified'/'none' oleh webhook
  };
  await store.saveToken(record);
  return { record, created: true };
}

// Validasi token untuk satu produk. Alasan penolakan hanya untuk log server,
// TIDAK ditampilkan ke pengunjung (halaman tolak selalu sama).
async function validateToken(token, product) {
  if (!token || typeof token !== 'string') return { ok: false, reason: 'missing' };
  const rec = await getStore().getToken(token);
  if (!rec) return { ok: false, reason: 'unknown' };
  if (rec.revoked) return { ok: false, reason: 'revoked' };
  if (rec.product !== product) return { ok: false, reason: 'wrong-product' };
  return { ok: true, record: rec };
}

async function revokeToken(token) {
  const store = getStore();
  const rec = await store.getToken(token);
  if (!rec) return null;
  rec.revoked = true;
  rec.revokedAt = Date.now();
  await store.saveToken(rec);
  return rec;
}

module.exports = { newToken, buildLink, issueToken, validateToken, revokeToken, normPhone };
