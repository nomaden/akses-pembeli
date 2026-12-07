'use strict';
// Pengiriman email via Resend (https://resend.com — gratis 100 email/hari).
// Tidak ada kredensial di file ini; API key dibaca dari env RESEND_API_KEY.
// CATATAN: akun Resend gratis hanya boleh mengirim DARI domain yang sudah
// diverifikasi di dashboard Resend. Tanpa domain terverifikasi, Resend hanya
// mengizinkan kirim ke alamat email pemilik akun Resend itu sendiri.
// Lihat README bagian "Email" sebelum mengaktifkan pengiriman otomatis.

async function sendAccessEmail({ to, name, productName, link, price }) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM || 'Muhjamilz <akses@muhjamilz.id>';
  if (!apiKey) return { ok: false, skipped: true, error: 'RESEND_API_KEY belum diisi' };

  const subject = `Akses ${productName} kamu sudah aktif`;
  const html = `
    <p>Halo ${escapeHtml(name || 'Kak')},</p>
    <p>Makasih ya sudah beli <b>${escapeHtml(productName)}</b> (Rp${Number(price || 0).toLocaleString('id-ID')}).</p>
    <p>Ini link akses khusus kamu — link ini cuma buat kamu, jangan dibagikan ke orang lain ya:</p>
    <p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>
    <p>Tinggal klik, aplikasinya langsung kebuka di browser HP atau laptop. Nggak perlu install apa-apa, nggak perlu login.</p>
    <p>Kalau linknya nggak bisa dibuka, balas email ini atau hubungi kami lewat WhatsApp.</p>
    <p>Salam,<br>Muhjamilz</p>
  `;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, html }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.message || `Resend HTTP ${res.status}` };
  return { ok: true, id: data.id };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

module.exports = { sendAccessEmail };
