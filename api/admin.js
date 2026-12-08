'use strict';
// Panel admin sederhana (bukan halaman publik).
// Akses: /api/admin?key=<ADMIN_SECRET>  atau header x-admin-key.
// Aksi (POST JSON): issue | revoke | resend | list.
//  - issue  { email, product } -> token + link baru
//  - revoke { token }           -> cabut akses pembeli itu
//  - resend { token }           -> kirim ulang email berisi link
//  - list   {}                  -> daftar semua token
const { getProduct, PRODUCTS } = require('../lib/products');
const { issueToken, buildLink, revokeToken } = require('../lib/tokens');
const { sendAccessEmail } = require('../lib/mail');
const { getStore } = require('../lib/store');

function authed(req, url) {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) return false;
  const key = url.searchParams.get('key') || req.headers['x-admin-key'];
  return key === secret;
}

function baseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

const ADMIN_HTML = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Admin Akses Pembeli</title>
<style>body{font-family:system-ui,sans-serif;background:#f6f4ef;color:#1c1917;margin:0;padding:24px}
.wrap{max-width:860px;margin:0 auto}h1{font-size:22px}
.card{background:#fff;border:1px solid #e7e5e4;border-radius:12px;padding:20px;margin:16px 0}
label{display:block;font-size:13px;margin:10px 0 4px}
input,select{width:100%;padding:10px;border:1px solid #d6d3d1;border-radius:8px;font-size:15px}
button{background:#b45309;color:#fff;border:0;border-radius:8px;padding:10px 16px;font-size:15px;cursor:pointer;margin-top:12px}
button.ghost{background:#fff;color:#1c1917;border:1px solid #d6d3d1}
table{width:100%;border-collapse:collapse;font-size:13px}
td,th{border-bottom:1px solid #eee;padding:8px 4px;text-align:left;vertical-align:top}
code{word-break:break-all}.ok{color:#15803d}.no{color:#b91c1c}
#out{white-space:pre-wrap;word-break:break-all;background:#fafaf9;border:1px solid #e7e5e4;border-radius:8px;padding:12px;margin-top:12px}
</style></head><body><div class="wrap">
<h1>Admin — Akses Pembeli</h1>
<div class="card"><h2 style="margin-top:0">Terbitkan link baru</h2>
<label>Email pembeli</label><input id="email" type="email" placeholder="pembeli@email.com">
<label>Produk</label><select id="product">
<option value="badai">Studio Prompt Badai — Rp15.000</option>
<option value="sky">Sky Ladder Studio — Rp23.000</option>
</select>
<button onclick="issue()">Buat link</button>
<div id="out"></div></div>
<div class="card"><h2 style="margin-top:0">Daftar akses</h2>
<button class="ghost" onclick="load()">Muat ulang</button>
<div id="list" style="margin-top:12px">—</div></div>
<script>
const key = new URLSearchParams(location.search).get('key') || '';
async function api(body){
  const r = await fetch('/api/admin?key='+encodeURIComponent(key), {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify(body)});
  return r.json();
}
async function issue(){
  const email = document.getElementById('email').value.trim();
  const product = document.getElementById('product').value;
  const d = await api({action:'issue', email, product});
  document.getElementById('out').textContent = d.ok
    ? 'LINK: ' + d.link + (d.emailSent ? ' (email terkirim)' : ' (email BELUM terkirim — kirim manual)')
    : 'GAGAL: ' + (d.error || 'tidak diketahui');
  load();
}
async function revoke(t){
  if(!confirm('Cabut akses token ini?')) return;
  await api({action:'revoke', token:t}); load();
}
async function resend(t){
  const d = await api({action:'resend', token:t});
  alert(d.ok ? 'Email terkirim ulang.' : 'Gagal: ' + (d.error||''));
  load();
}
async function load(){
  const d = await api({action:'list'});
  const el = document.getElementById('list');
  if(!d.ok){ el.textContent = 'Gagal memuat.'; return; }
  if(!d.tokens.length){ el.textContent = 'Belum ada akses diterbitkan.'; return; }
  const NAMES = {badai:'Studio Prompt Badai', sky:'Sky Ladder Studio'};
  const HOOKS = {badai:'Siap bikin badai? 🌩️', sky:'Siap naik ke ketinggian? 🧗'};
  el.innerHTML = '<table><tr><th>Email / Produk</th><th>Dibuat</th><th>Status</th><th>Aksi</th></tr>' +
    d.tokens.map(t => {
      const link = location.origin + '/' + t.product + '?k=' + t.token;
      const msg = (HOOKS[t.product]||'Link akses kamu sudah siap!') +
        '\\n\\nMakasih udah beli ' + (NAMES[t.product]||t.product) + ' di Aitheria Digital!' +
        '\\n\\nIni link akses kamu:\\n' + link +
        '\\n\\nKetuk linknya — aplikasinya langsung kebuka di browser, nggak perlu install apa-apa.' +
        '\\n\\n🔖 Bookmark link ini di browser kamu supaya gampang dibuka lagi kapan aja, tanpa nyari-nyari chat ini.' +
        '\\n\\nLink ini khusus buat kamu, jangan dibagikan ke orang lain ya.' +
        '\\n\\nSelamat berkarya! 🎉' +
        '\\n\\nUdah kebuka? Balas pesan ini ya — dan kalau udah bikin sesuatu yang keren, tag @muhjamilz biar gue lihat.' +
        '\\n— Aitheria Digital';
      const wa = (t.phone ? 'https://wa.me/' + t.phone : 'https://wa.me/') + '?text=' + encodeURIComponent(msg);
      return '<tr><td>'+t.email+'<br><b>'+(NAMES[t.product]||t.product)+'</b>' +
      (t.phone ? '<br>WA: +' + t.phone : '<br><span class="no">tanpa nomor WA</span>') +
      '<br><code>'+t.token.slice(0,12)+'…</code></td><td>'+
      new Date(t.createdAt).toLocaleString('id-ID')+'</td><td>'+
      (t.revoked ? '<span class="no">DICABUT</span>' : '<span class="ok">AKTIF</span>') + '<br>' +
      (t.emailSent ? 'email terkirim' : 'email belum terkirim') + '</td><td>'+
      (t.revoked ? '' : '<button class="ghost" onclick="copyLink(\\''+t.token+'\\',\\''+t.product+'\\')">Salin link</button> ') +
      (t.revoked ? '' : '<button class="ghost" onclick="window.open(\\''+wa+'\\',\\'_blank\\')">Kirim WA</button> ') +
      (t.revoked ? '' : '<button class="ghost" onclick="resend(\\''+t.token+'\\')">Kirim ulang</button> ') +
      (t.revoked ? '' : '<button class="ghost" onclick="revoke(\\''+t.token+'\\')">Cabut</button>') +
      '</td></tr>';
    }).join('') + '</table>';
}
function copyLink(token, product){
  const link = location.origin + '/' + product + '?k=' + token;
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(link).then(()=>alert('Link disalin.')).catch(()=>prompt('Salin link:', link));
  } else prompt('Salin link:', link);
}
load();
</script></div></body></html>`;

module.exports = async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (!authed(req, url)) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
    return;
  }
  if (req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(ADMIN_HTML);
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'method_not_allowed' }));
    return;
  }

  const body = await readJson(req);
  const store = getStore();
  const json = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };

  try {
    if (body.action === 'issue') {
      const email = String(body.email || '').trim().toLowerCase();
      const product = body.product;
      if (!email.includes('@') || !getProduct(product)) {
        json(400, { ok: false, error: 'email atau produk tidak valid' });
        return;
      }
      const { record } = await issueToken({ email, product, source: 'manual' });
      const link = buildLink(baseUrl(req), product, record.token);
      const mail = await sendAccessEmail({
        to: email, name: '', productName: getProduct(product).name, link, price: getProduct(product).price,
      });
      if (mail.ok) {
        record.emailSent = true;
        record.emailSentAt = Date.now();
        await store.saveToken(record);
      }
      json(200, { ok: true, link, token: record.token, emailSent: mail.ok, mailError: mail.error || null });
      return;
    }

    if (body.action === 'revoke') {
      const rec = await revokeToken(body.token);
      if (!rec) { json(404, { ok: false, error: 'token tidak ditemukan' }); return; }
      json(200, { ok: true, email: rec.email, product: rec.product });
      return;
    }

    if (body.action === 'resend') {
      const rec = await store.getToken(body.token);
      if (!rec) { json(404, { ok: false, error: 'token tidak ditemukan' }); return; }
      if (rec.revoked) { json(400, { ok: false, error: 'token sudah dicabut' }); return; }
      const link = buildLink(baseUrl(req), rec.product, rec.token);
      const mail = await sendAccessEmail({
        to: rec.email, name: '', productName: getProduct(rec.product).name,
        link, price: rec.amount != null ? rec.amount : getProduct(rec.product).price,
      });
      if (mail.ok) {
        rec.emailSent = true;
        rec.emailSentAt = Date.now();
        await store.saveToken(rec);
      }
      json(200, { ok: mail.ok, emailSent: mail.ok, error: mail.error || null });
      return;
    }

    if (body.action === 'list') {
      const tokens = await store.listTokens();
      json(200, {
        ok: true,
        tokens: tokens.map((t) => ({
          token: t.token, email: t.email, product: t.product, orderId: t.orderId,
          phone: t.phone || null,
          createdAt: t.createdAt, revoked: t.revoked, emailSent: t.emailSent, source: t.source,
        })),
      });
      return;
    }

    json(400, { ok: false, error: 'action tidak dikenal' });
  } catch (err) {
    console.error('admin error:', err);
    json(500, { ok: false, error: 'internal' });
  }
};
