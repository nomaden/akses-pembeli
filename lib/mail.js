'use strict';
// Pengiriman email akses pembeli — dua jalur, tanpa dependensi tambahan:
//
//   1. Gmail SMTP (UTAMA, sejak 2026-12-08): kirim dari akun Gmail Raihan
//      pakai App Password, jadi email link akses sampai instan ke pembeli
//      tanpa perlu beli domain terverifikasi. Env yang dibutuhkan:
//        GMAIL_USER          alamat Gmail pengirim, misal izam.nomaden@gmail.com
//        GMAIL_APP_PASSWORD  App Password 16 karakter (tanpa spasi) dari
//                            Google Account -> Keamanan -> Verifikasi 2 langkah
//                            -> Sandi aplikasi. BUKAN password Gmail biasa.
//        EMAIL_FROM          nama+alamat pengirim, misal 'Muhjamilz <...@gmail.com>'
//      Host/port bisa di-override buat tes lokal:
//        GMAIL_SMTP_HOST (default smtp.gmail.com), GMAIL_SMTP_PORT (default 465),
//        GMAIL_SMTP_SECURE ('1' = TLS langsung di port 465, '0' = plain, tes lokal).
//   2. Resend (FALLBACK): dipakai hanya kalau env Gmail tidak terisi.
//      Tetap butuh domain terverifikasi untuk kirim ke alamat sembarang;
//      tanpa itu Resend hanya boleh kirim ke email pemilik akun Resend.
//
// Tidak ada kredensial di file ini; semuanya dibaca dari env Vercel.
// SMTP diimplementasi langsung di atas tls/net bawaan Node (tanpa nodemailer)
// supaya package.json tetap tanpa dependensi.
const tls = require('tls');
const net = require('net');

function buildBodies({ name, productName, link, price }) {
  const subject = `Akses ${productName} kamu sudah aktif`;
  const text = [
    `Halo ${name || 'Kak'},`,
    '',
    `Makasih ya sudah beli ${productName} (Rp${Number(price || 0).toLocaleString('id-ID')}).`,
    '',
    'Ini link akses khusus kamu — link ini cuma buat kamu, jangan dibagikan ke orang lain ya:',
    link,
    '',
    'Tinggal klik, aplikasinya langsung kebuka di browser HP atau laptop. Nggak perlu install apa-apa, nggak perlu login.',
    '',
    'Kalau linknya nggak bisa dibuka, balas email ini atau hubungi kami lewat WhatsApp.',
    '',
    'Salam,',
    'Muhjamilz',
  ].join('\r\n');
  const html = `
    <p>Halo ${escapeHtml(name || 'Kak')},</p>
    <p>Makasih ya sudah beli <b>${escapeHtml(productName)}</b> (Rp${Number(price || 0).toLocaleString('id-ID')}).</p>
    <p>Ini link akses khusus kamu — link ini cuma buat kamu, jangan dibagikan ke orang lain ya:</p>
    <p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>
    <p>Tinggal klik, aplikasinya langsung kebuka di browser HP atau laptop. Nggak perlu install apa-apa, nggak perlu login.</p>
    <p>Kalau linknya nggak bisa dibuka, balas email ini atau hubungi kami lewat WhatsApp.</p>
    <p>Salam,<br>Muhjamilz</p>
  `;
  return { subject, text, html };
}

function buildMimeMessage({ to, name, productName, link, price, from }) {
  const { subject, text, html } = buildBodies({ name, productName, link, price });
  const boundary = `akses-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    text,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    html,
    '',
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

// Percakapan SMTP minimal: baca balasan (termasuk multi-baris "250-..."),
// kirim perintah, cek kode balasan yang diharapkan. Resolve sekali, saat
// koneksi siap (secureConnect untuk TLS, connect untuk plain).
function smtpConnect({ host, port, secure, timeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    let buf = Buffer.alloc(0);
    const waiters = [];
    let done = false;
    const timer = setTimeout(() => fail(new Error(`SMTP timeout ke ${host}:${port}`)), timeoutMs);
    function fail(err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch { /* abaikan */ }
      reject(err);
    }
    socket.on('error', fail);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const text = buf.toString('utf8');
      const lines = text.split('\r\n');
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^(\d{3}) /);
        if (m) {
          const code = Number(m[1]);
          const full = lines.slice(0, i + 1).join('\r\n');
          buf = Buffer.from(lines.slice(i + 1).join('\r\n'), 'utf8');
          const w = waiters.shift();
          if (w) w({ code, text: full });
          return;
        }
      }
    });
    function expect(code, cmd) {
      return new Promise((resolveExpect, rejectExpect) => {
        waiters.push(({ code: got, text }) => {
          if (got === code) resolveExpect(text);
          else rejectExpect(new Error(`SMTP: harap ${code}, dapat ${got} — ${text.trim().slice(0, 200)}`));
        });
        if (cmd !== undefined) socket.write(cmd);
      });
    }
    const ready = secure ? 'secureConnect' : 'connect';
    socket.once(ready, async () => {
      try {
        await expect(220);
        await expect(250, 'EHLO akses-pembeli\r\n');
        resolve({ expect, close: () => { try { socket.destroy(); } catch { /* abaikan */ } } });
      } catch (err) { fail(err); }
    });
  });
}

async function sendViaGmail({ to, name, productName, link, price, from }) {
  const user = (process.env.GMAIL_USER || '').trim();
  const pass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  if (!user || !pass) return { ok: false, skipped: true, error: 'GMAIL_USER / GMAIL_APP_PASSWORD belum diisi' };
  const host = process.env.GMAIL_SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.GMAIL_SMTP_PORT || 465);
  const secure = (process.env.GMAIL_SMTP_SECURE || '1') !== '0';
  const message = buildMimeMessage({ to, name, productName, link, price, from });
  // Dot-stuffing: baris yang diawali '.' harus diawali '.' lagi (RFC 5321).
  const stuffed = message.split('\r\n').map((l) => (l.startsWith('.') ? `.${l}` : l)).join('\r\n');
  let client;
  try {
    client = await smtpConnect({ host, port, secure });
    await client.expect(334, 'AUTH LOGIN\r\n');
    await client.expect(334, `${Buffer.from(user).toString('base64')}\r\n`);
    await client.expect(235, `${Buffer.from(pass).toString('base64')}\r\n`);
    await client.expect(250, `MAIL FROM:<${user}>\r\n`);
    await client.expect(250, `RCPT TO:<${to}>\r\n`);
    await client.expect(354, 'DATA\r\n');
    await client.expect(250, `${stuffed}\r\n.\r\n`);
    await client.expect(221, 'QUIT\r\n');
    return { ok: true, provider: 'gmail' };
  } catch (err) {
    return { ok: false, provider: 'gmail', error: err.message };
  } finally {
    if (client) client.close();
  }
}

async function sendViaResend({ to, name, productName, link, price, from }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { ok: false, skipped: true, error: 'RESEND_API_KEY belum diisi' };
  const { subject, html } = buildBodies({ name, productName, link, price });
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, html }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, provider: 'resend', error: data.message || `Resend HTTP ${res.status}` };
  return { ok: true, provider: 'resend', id: data.id };
}

async function sendAccessEmail({ to, name, productName, link, price }) {
  const from = process.env.EMAIL_FROM
    || (process.env.GMAIL_USER ? `Muhjamilz <${process.env.GMAIL_USER}>` : 'Muhjamilz <akses@muhjamilz.id>');
  // Gmail dulu kalau kredensialnya ada; kalau gagal, JANGAN diam-diam
  // jatuh ke Resend (biar kegagalannya kelihatan di log + admin), kecuali
  // memang kredensial Gmail belum diisi sama sekali.
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    return sendViaGmail({ to, name, productName, link, price, from });
  }
  return sendViaResend({ to, name, productName, link, price, from });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

module.exports = { sendAccessEmail, sendViaGmail, sendViaResend, buildBodies, buildMimeMessage };
