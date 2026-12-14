'use strict';
// GET /badai?k=<token> dan /sky?k=<token> (rewrite di vercel.json)
// /foto-produk adalah app gratis publik (public/foto-produk.html) — tidak lewat gate ini.
// Mengecek token ke store; kalau valid, sajikan file aplikasi produk.
// File aplikasi TIDAK ditaruh di public/ — hanya function ini yang boleh
// membacanya, jadi tidak ada URL langsung yang bisa dilewati.
const fs = require('fs');
const path = require('path');
const { PRODUCTS, getProduct } = require('../lib/products');
const { validateToken } = require('../lib/tokens');

function appFilePath(product) {
  const file = getProduct(product).appFile;
  const candidates = [
    process.env.APPS_DIR ? path.join(process.env.APPS_DIR, file) : null,
    path.join(process.cwd(), 'apps', file),
    path.join(__dirname, '..', 'apps', file),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[1];
}

const DENIED_HTML = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Akses Ditolak</title>
<style>body{font-family:system-ui,sans-serif;background:#f6f4ef;color:#1c1917;
display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px}
.card{background:#fff;border:1px solid #e7e5e4;border-radius:16px;max-width:480px;
padding:32px;box-shadow:0 8px 30px rgba(0,0,0,.06);text-align:center}
h1{font-size:22px;margin:0 0 12px}.muted{color:#57534e;line-height:1.6}
a{color:#b45309}</style></head><body><div class="card">
<h1>Link ini tidak bisa dibuka</h1>
<p class="muted">Link akses ini tidak valid, sudah dicabut, atau bukan untuk produk ini.
Kalau kamu sudah membeli produknya, cek email pembelianmu dan buka link yang
dikirim ke sana. Kalau masih bermasalah, balas email pembelianmu atau
hubungi kami lewat WhatsApp.</p>
<p class="muted"><a href="https://lynk.id/muhjamilz">Kembali ke toko</a></p>
</div></body></html>`;

module.exports = async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    // Produk dari path (/badai, /sky) atau query (?product=badai).
    const fromPath = url.pathname.replace(/^\//, '').split('/')[0];
    const product = Object.prototype.hasOwnProperty.call(PRODUCTS, fromPath)
      ? fromPath
      : url.searchParams.get('product');
    const token = url.searchParams.get('k');

    if (!getProduct(product)) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DENIED_HTML);
      return;
    }

    const check = await validateToken(token, product);
    if (!check.ok) {
      // Alasan penolakan HANYA di log server — pengunjung selalu melihat
      // halaman yang sama, supaya tidak bisa menebak token yang benar.
      console.log(JSON.stringify({ gate: 'denied', product, reason: check.reason }));
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(DENIED_HTML);
      return;
    }

    const html = fs.readFileSync(appFilePath(product), 'utf8');
    console.log(JSON.stringify({ gate: 'allowed', product, email: check.record.email }));
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store, private',
    });
    res.end(html);
  } catch (err) {
    console.error('gate error:', err);
    res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(DENIED_HTML);
  }
};
