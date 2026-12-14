'use strict';
// Uji lokal sistem akses per-pembeli (tanpa Vercel, tanpa Upstash, tanpa Resend asli).
// Jalankan:  npm test   (dari ~/workspace/akses-pembeli, setelah npm run sync-apps)
// Mode penyimpanan: memory. Email: fetch dimock — tidak ada email betulan terkirim.
process.env.STORE = 'memory';
process.env.ADMIN_SECRET = 'test-admin-secret';
process.env.RESEND_API_KEY = 're_test_key';
process.env.EMAIL_FROM = 'Muhjamilz <akses@muhjamilz.id>';
process.env.LYNK_MERCHANT_KEY = 'test-merchant-key';
process.env.APPS_DIR = require('path').join(__dirname, '..', 'apps');

const crypto = require('crypto');
const gate = require('../api/gate');
const webhook = require('../api/webhook/lynk');
const admin = require('../api/admin');
const { getStore } = require('../lib/store');
const { issueToken, buildLink } = require('../lib/tokens');
const { matchProduct } = require('../lib/products');

// ---- mock fetch (Resend) ----
const mailCalls = [];
global.fetch = async (url, opts) => {
  mailCalls.push({ url, body: JSON.parse(opts.body) });
  return { ok: true, status: 200, json: async () => ({ id: 're_mock123' }) };
};

// ---- mock req/res ----
function mockReq({ method = 'GET', url = '/', headers = {}, body = null }) {
  const listeners = {};
  const req = {
    method, url,
    headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    on(event, fn) { (listeners[event] = listeners[event] || []).push(fn); return req; },
    _emit() {
      if (body !== null) (listeners.data || []).forEach((f) => f(Buffer.from(body)));
      (listeners.end || []).forEach((f) => f());
    },
  };
  return req;
}
function mockRes() {
  let resolve;
  const done = new Promise((r) => { resolve = r; });
  const res = {
    statusCode: null, headers: {}, chunks: [],
    writeHead(code, headers) { this.statusCode = code; Object.assign(this.headers, headers || {}); },
    end(chunk) { if (chunk) this.chunks.push(Buffer.from(chunk)); resolve(this); },
    get body() { return Buffer.concat(this.chunks).toString('utf8'); },
    done,
  };
  return res;
}
async function call(handler, reqOpts) {
  const req = mockReq(reqOpts);
  const res = mockRes();
  const p = handler(req, res);
  req._emit();
  await p;
  return res;
}

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
}

(async () => {
  console.log('== 1. Terbitkan token: tiap pembeli berbeda ==');
  const a = await issueToken({ email: 'ani@example.com', product: 'badai', source: 'manual' });
  const b = await issueToken({ email: 'budi@example.com', product: 'badai', source: 'manual' });
  const c = await issueToken({ email: 'ani@example.com', product: 'sky', source: 'manual' });
  check('token A != token B (pembeli beda)', a.record.token !== b.record.token);
  check('token Badai != token Sky (produk beda)', a.record.token !== c.record.token);
  check('token panjang 43 karakter (256-bit)', a.record.token.length === 43);
  const linkA = buildLink('https://akses.example.com', 'badai', a.record.token);
  const linkB = buildLink('https://akses.example.com', 'badai', b.record.token);
  check('link tiap pembeli berbeda', linkA !== linkB);
  check('format link benar', linkA.startsWith('https://akses.example.com/badai?k='));

  console.log('== 2. Gate: token valid tampilkan aplikasi ==');
  let r = await call(gate, { url: `/badai?k=${a.record.token}` });
  check('gate valid -> 200', r.statusCode === 200, `dapat ${r.statusCode}`);
  check('gate valid -> isi aplikasi Badai tampil', r.body.includes('Studio Prompt Badai'));
  check('gate valid -> no-store (tidak di-cache)', /no-store/.test(r.headers['Cache-Control'] || ''));
  r = await call(gate, { url: `/sky?k=${c.record.token}` });
  check('gate valid Sky -> 200 + isi Sky', r.statusCode === 200 && r.body.includes('Sky Ladder Studio'));
  // Studio Foto Produk = app gratis publik (public/foto-produk.html, rewrite
  // /foto-produk di vercel.json) — bukan produk bergate: tidak ada token,
  // webhook lynk.id untuk nama itu tidak boleh menerbitkan akses.
  const fs = require('fs');
  const path = require('path');
  const publicApp = fs.readFileSync(path.join(__dirname, '..', 'public', 'foto-produk.html'), 'utf8');
  check('app publik Foto Produk ada + berisi app gratis', publicApp.includes('Studio Foto Produk'));
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  const fpRewrite = vercelCfg.rewrites.find((rw) => rw.source === '/foto-produk');
  check('rewrite /foto-produk -> file publik (tanpa gate)', !!fpRewrite && fpRewrite.destination === '/foto-produk.html');
  check('webhook nama Foto Produk tidak menerbitkan akses', matchProduct('Studio Prompt Foto Produk') === null);
  check('produk Badai tetap terdeteksi', matchProduct('Studio Prompt Badai') === 'badai');

  console.log('== 3. Gate: token salah / kosong / produk salah -> ditolak ==');
  r = await call(gate, { url: '/badai?k=token-ngawur-123' });
  check('token salah -> 403', r.statusCode === 403, `dapat ${r.statusCode}`);
  check('token salah -> halaman tolak sopan, tanpa isi aplikasi', r.body.includes('tidak bisa dibuka') && !r.body.includes('Buat prompt'));
  r = await call(gate, { url: '/badai' });
  check('tanpa token -> 403', r.statusCode === 403);
  r = await call(gate, { url: `/sky?k=${a.record.token}` });
  check('token Badai dipakai di /sky -> 403', r.statusCode === 403, `dapat ${r.statusCode}`);

  console.log('== 4. Revoke: token dicabut -> ditolak ==');
  const store = getStore();
  const rec = await store.getToken(a.record.token);
  rec.revoked = true; rec.revokedAt = Date.now();
  await store.saveToken(rec);
  r = await call(gate, { url: `/badai?k=${a.record.token}` });
  check('token dicabut -> 403', r.statusCode === 403, `dapat ${r.statusCode}`);

  console.log('== 5. Webhook lynk.id: pembayaran sukses -> token + email ==');
  mailCalls.length = 0;
  const payload1 = {
    event: 'payment.success',
    data: {
      order_id: 'ORD-1001',
      customer_name: 'Citra',
      customer_email: 'citra@example.com',
      customer_phone: '6281234567890',
      product_name: 'Studio Prompt Badai',
      total_amount: 20000,
    },
  };
  const sig1 = crypto.createHmac('sha256', 'test-merchant-key').update(JSON.stringify(payload1)).digest('hex');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': sig1 },
    body: JSON.stringify(payload1),
  });
  check('webhook valid -> 200', r.statusCode === 200, `dapat ${r.statusCode} ${r.body}`);
  const w1 = JSON.parse(r.body);
  check('webhook -> token dibuat + email terkirim', w1.ok === true && w1.created === true && w1.emailSent === true, r.body);
  check('email dikirim ke email pembeli', mailCalls.length === 1 && mailCalls[0].body.to[0] === 'citra@example.com');
  check('email berisi link akses', mailCalls[0].body.html.includes('/badai?k='));
  const saved = await store.getByOrder('ORD-1001');
  check('token tersimpan dengan order_id', saved && saved.email === 'citra@example.com' && saved.product === 'badai');

  console.log('== 5b. Webhook: email tulis jumlah yang dibayar, bukan harga list ==');
  mailCalls.length = 0;
  const payloadPaid = {
    event: 'payment.success',
    data: {
      order_id: 'ORD-1005',
      customer_name: 'Eka',
      customer_email: 'eka@example.com',
      product_name: 'Studio Prompt Badai',
      total_amount: 100,
    },
  };
  const sigPaid = crypto.createHmac('sha256', 'test-merchant-key').update(JSON.stringify(payloadPaid)).digest('hex');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': sigPaid },
    body: JSON.stringify(payloadPaid),
  });
  const wPaid = JSON.parse(r.body);
  check('webhook tes Rp100 -> token + email terkirim', wPaid.ok === true && wPaid.created === true && wPaid.emailSent === true, r.body);
  check('email tulis (Rp100) jumlah dibayar, bukan harga list', mailCalls.length === 1 && mailCalls[0].body.html.includes('(Rp100)'), (mailCalls[0] || {}).body ? mailCalls[0].body.html.slice(0, 300) : 'tidak ada email');
  const savedPaid = await store.getByOrder('ORD-1005');
  check('jumlah dibayar tersimpan di record', savedPaid && savedPaid.amount === 100);

  console.log('== 6. Webhook: order sama dikirim 2x -> tidak duplikat ==');
  mailCalls.length = 0;
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': sig1 },
    body: JSON.stringify(payload1),
  });
  const w2 = JSON.parse(r.body);
  check('webhook ulang -> created=false, email tidak dikirim lagi', w2.created === false && mailCalls.length === 0, r.body);

  console.log('== 7. Webhook: bentuk payload datar (tanpa nesting data) ==');
  const payload2 = {
    orderId: 'ORD-1002', email: 'dedi@example.com',
    product: 'Sky Ladder Studio', amount: 23000, name: 'Dedi',
  };
  const sig2 = crypto.createHmac('sha256', 'test-merchant-key').update(JSON.stringify(payload2)).digest('hex');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-signature': `sha256=${sig2}` },
    body: JSON.stringify(payload2),
  });
  const w3 = JSON.parse(r.body);
  check('payload datar -> token Sky dibuat', w3.ok === true && w3.created === true, r.body);
  const saved2 = await store.getByOrder('ORD-1002');
  check('produk terdeteksi Sky dari nama', saved2 && saved2.product === 'sky');

  console.log('== 7b. Webhook: bentuk ASLI lynk.id 2026-12-07 (items[].title + refId) ==');
  // Bentuk nyata dari Webhook History lynk.id, 07 Des 2026 20:51 WIB.
  // Sebelum perbaikan, extractor tidak mengenali key "title" dan "refId"
  // sehingga product=null -> webhook jawab missing_email_or_product dan
  // tidak ada token yang dibuat (tes beli Rp1.000, REF 9a0fecda...).
  const payloadReal = {
    event: 'payment.received',
    data: {
      message_action: 'SUCCESS', message_code: '0',
      message_data: {
        createdAt: '2026-12-07T20:51:06',
        customer: { email: 'banana.prompting1@gmail.com', name: '', phone: '' },
        items: [{ title: 'Studio Prompt Badai', price: 1000, qty: 1 }],
        refId: '9a0fecdaa74743901d1d6fd783b59de6',
        totals: { customerPay: 1007, grandTotal: 1000 },
      },
    },
  };
  const sigReal = crypto.createHmac('sha256', 'test-merchant-key').update(JSON.stringify(payloadReal)).digest('hex');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': sigReal },
    body: JSON.stringify(payloadReal),
  });
  const wReal = JSON.parse(r.body);
  check('payload asli lynk.id -> token dibuat', wReal.ok === true && wReal.created === true, r.body);
  const savedReal = await store.getByOrder('9a0fecdaa74743901d1d6fd783b59de6');
  check('produk terdeteksi Badai + orderId refId tersimpan', savedReal && savedReal.product === 'badai' && savedReal.email === 'banana.prompting1@gmail.com');

  console.log('== 8. Webhook: tanda tangan salah -> 401, tanpa token ==');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': '0'.repeat(64) },
    body: JSON.stringify({ order_id: 'ORD-1004', customer_email: 'x@example.com', product_name: 'Studio Prompt Badai' }),
  });
  check('signature salah -> 401', r.statusCode === 401, `dapat ${r.statusCode}`);
  check('tidak ada token untuk ORD-1004', (await store.getByOrder('ORD-1004')) === null);

  console.log('== 9. Webhook: ping Test URL -> 200 tanpa token ==');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'webhook.test' }),
  });
  const w4 = JSON.parse(r.body);
  check('test ping -> 200 test:true', r.statusCode === 200 && w4.test === true, r.body);

  console.log('== 10. Admin: tanpa kunci -> 401; dengan kunci -> issue/list/revoke ==');
  r = await call(admin, { method: 'POST', url: '/api/admin', body: JSON.stringify({ action: 'list' }) });
  check('admin tanpa kunci -> 401', r.statusCode === 401, `dapat ${r.statusCode}`);
  r = await call(admin, {
    method: 'POST', url: '/api/admin?key=test-admin-secret',
    body: JSON.stringify({ action: 'issue', email: 'ella@example.com', product: 'sky' }),
  });
  const adm = JSON.parse(r.body);
  check('admin issue -> 200 + link', r.statusCode === 200 && adm.ok && adm.link.includes('/sky?k='), r.body);
  r = await call(admin, { method: 'POST', url: '/api/admin?key=test-admin-secret', body: JSON.stringify({ action: 'list' }) });
  const list = JSON.parse(r.body);
  check('admin list -> menampilkan token', list.ok && list.tokens.some((t) => t.email === 'ella@example.com'), r.body);
  r = await call(admin, {
    method: 'POST', url: '/api/admin?key=test-admin-secret',
    body: JSON.stringify({ action: 'revoke', token: adm.token }),
  });
  check('admin revoke -> 200', r.statusCode === 200 && JSON.parse(r.body).ok, r.body);
  r = await call(gate, { url: `/sky?k=${adm.token}` });
  check('token hasil revoke admin -> gate 403', r.statusCode === 403, `dapat ${r.statusCode}`);

  console.log('== 11. Webhook: skema tanda tangan alternatif + diagnostik 401 ==');
  // B. HMAC atas "{timestamp}.{raw body}" (gaya Stripe). Resend lynk.id yang
  // asli tetap 401 setelah kunci + redeploy dibetulkan (2026-12-08), jadi
  // skema raw-body saja tidak cukup — lynk.id kemungkinan memakai skema ini.
  const payloadTs = { orderId: 'ORD-1011', email: 'ts@example.com', product: 'Studio Prompt Badai', amount: 20000 };
  const tsNow = String(Math.floor(Date.now() / 1000));
  const sigTs = crypto.createHmac('sha256', 'test-merchant-key').update(`${tsNow}.${JSON.stringify(payloadTs)}`).digest('hex');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': `sha256=${sigTs}`, 'x-webhook-timestamp': tsNow },
    body: JSON.stringify(payloadTs),
  });
  const wTs = JSON.parse(r.body);
  check('skema timestamp.body -> token dibuat', r.statusCode === 200 && wTs.ok === true && wTs.created === true, r.body);
  // C. Standard Webhooks: "v1," + base64 atas "{id}.{timestamp}.{body}".
  const payloadSw = { orderId: 'ORD-1012', email: 'sw@example.com', product: 'Sky Ladder Studio', amount: 23000 };
  const widSw = 'msg_test123';
  const sigSw = crypto.createHmac('sha256', 'test-merchant-key').update(`${widSw}.${tsNow}.${JSON.stringify(payloadSw)}`).digest('base64');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'webhook-signature': `v1,${sigSw}`, 'webhook-id': widSw, 'webhook-timestamp': tsNow },
    body: JSON.stringify(payloadSw),
  });
  const wSw = JSON.parse(r.body);
  check('skema id.timestamp.body v1,base64 -> token dibuat', r.statusCode === 200 && wSw.ok === true && wSw.created === true, r.body);
  // Diagnostik: 401 membawa field flat (bukan array bersarang) supaya tampil
  // utuh di dialog Detail lynk.id.
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': '0'.repeat(64) },
    body: JSON.stringify({ order_id: 'ORD-1013', customer_email: 'y@example.com', product_name: 'Studio Prompt Badai' }),
  });
  const wDiag = JSON.parse(r.body);
  check('401 membawa diagnostik flat', r.statusCode === 401 && wDiag.error === 'bad_signature' && wDiag.sig_header === 'x-lynk-signature' && wDiag.sig_preview === '00000000000000000000' && wDiag.sig_len === 64 && typeof wDiag.headers === 'string' && wDiag.headers.includes('x-lynk-signature'), r.body);

  console.log('== 12. Webhook: varian kunci + header timestamp tak biasa ==');
  // Kunci dengan spasi di ujung (paste dari HP) tetap lolos karena di-trim.
  process.env.LYNK_MERCHANT_KEY = 'test-merchant-key   ';
  const payloadTrim = { orderId: 'ORD-1014', email: 'trim@example.com', product: 'Studio Prompt Badai', amount: 20000 };
  const sigTrim = crypto.createHmac('sha256', 'test-merchant-key').update(JSON.stringify(payloadTrim)).digest('hex');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': sigTrim },
    body: JSON.stringify(payloadTrim),
  });
  check('kunci ber-spasi di ujung tetap lolos (trim)', r.statusCode === 200 && JSON.parse(r.body).created === true, r.body);
  process.env.LYNK_MERCHANT_KEY = 'test-merchant-key';
  // Kunci tampil sebagai base64 di dashboard, HMAC memakai hasil decode-nya.
  process.env.LYNK_MERCHANT_KEY = Buffer.from('test-merchant-key').toString('base64');
  const payloadB64 = { orderId: 'ORD-1015', email: 'b64@example.com', product: 'Sky Ladder Studio', amount: 23000 };
  const sigB64 = crypto.createHmac('sha256', 'test-merchant-key').update(JSON.stringify(payloadB64)).digest('hex');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': sigB64 },
    body: JSON.stringify(payloadB64),
  });
  check('kunci base64 ter-decode sebelum HMAC', r.statusCode === 200 && JSON.parse(r.body).created === true, r.body);
  process.env.LYNK_MERCHANT_KEY = 'test-merchant-key';
  // Header timestamp dengan nama tak biasa tetap dikenali skema timestamp.body.
  const payloadTs2 = { orderId: 'ORD-1016', email: 'ts2@example.com', product: 'Studio Prompt Badai', amount: 20000 };
  const sigTs2 = crypto.createHmac('sha256', 'test-merchant-key').update(`${tsNow}.${JSON.stringify(payloadTs2)}`).digest('hex');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': sigTs2, 'x-lynk-delivery-timestamp': tsNow },
    body: JSON.stringify(payloadTs2),
  });
  check('timestamp.body via header tak biasa -> token dibuat', r.statusCode === 200 && JSON.parse(r.body).created === true, r.body);

  console.log('== 13. Webhook: header x-lynk-signature-v2 (temuan 2026-12-08) ==');
  // lynk.id ternyata mengirim DUA tanda tangan: x-lynk-signature (v1, HMAC
  // atas raw body — TIDAK cocok dengan Merchant Key yang terpasang) dan
  // x-lynk-signature-v2 ("sha256=" + HMAC atas "{timestamp}.{raw body}",
  // timestamp di x-lynk-timestamp). Sebelum perbaikan ini, kode tidak pernah
  // memeriksa header v2 sama sekali, jadi skema timestamp.body tidak pernah
  // teruji terhadap nilai yang benar.
  const payloadV2 = { orderId: 'ORD-1017', email: 'v2@example.com', product: 'Studio Prompt Badai', amount: 20000 };
  const sigV1wrong = '0'.repeat(64);
  const sigV2 = `sha256=${crypto.createHmac('sha256', 'test-merchant-key').update(`${tsNow}.${JSON.stringify(payloadV2)}`).digest('hex')}`;
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': sigV1wrong, 'x-lynk-signature-v2': sigV2, 'x-lynk-timestamp': tsNow },
    body: JSON.stringify(payloadV2),
  });
  const wV2 = JSON.parse(r.body);
  check('v1 salah + v2 benar -> token dibuat via v2', r.statusCode === 200 && wV2.ok === true && wV2.created === true, r.body);

  console.log('== 14. Webhook: formula RESMI lynk.id (SHA256 amount+refId+message_id+key) ==');
  // Dokumentasi Postman resmi "Lynk Webhook" (dibaca 2026-12-08): signature
  // = SHA256 hex atas string amount + refId + message_id + merchantKey
  // (SHA-256 biasa, BUKAN HMAC). Inilah yang dipakai lynk.id — semua tebakan
  // HMAC sebelumnya gagal karena formulanya memang bukan HMAC.
  const payloadDoc = {
    event: 'payment.received',
    data: {
      message_action: 'SUCCESS',
      message_data: {
        createdAt: '2026-12-07T20:51:06',
        customer: { email: 'doc@example.com', name: '', phone: '' },
        items: [{ title: 'Studio Prompt Badai', price: 1000, qty: 1 }],
        refId: 'DOC-REF-1017',
        message_id: 'MSG-20261207-205106',
        totals: { customerPay: 1007, grandTotal: 1000 },
      },
    },
  };
  const sigDoc = crypto.createHash('sha256').update('1000' + 'DOC-REF-1017' + 'MSG-20261207-205106' + 'test-merchant-key').digest('hex');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': sigDoc },
    body: JSON.stringify(payloadDoc),
  });
  const wDoc = JSON.parse(r.body);
  check('formula resmi -> token dibuat', r.statusCode === 200 && wDoc.ok === true && wDoc.created === true, r.body);
  // Formula resmi lolos meski HMAC-nya salah (formula dicoba dulu).
  const sigHmacWrong = crypto.createHmac('sha256', 'test-merchant-key').update(JSON.stringify(payloadDoc)).digest('hex');
  const payloadDoc2 = JSON.parse(JSON.stringify(payloadDoc));
  payloadDoc2.data.message_data.refId = 'ORD-1018';
  payloadDoc2.data.message_data.customer.email = 'doc2@example.com';
  const sigDoc2 = crypto.createHash('sha256').update('1000' + 'ORD-1018' + 'MSG-20261207-205106' + 'test-merchant-key').digest('hex');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': sigDoc2, 'x-lynk-signature-v2': sigHmacWrong },
    body: JSON.stringify(payloadDoc2),
  });
  check('formula resmi + v2 HMAC salah -> tetap lolos via formula', r.statusCode === 200 && JSON.parse(r.body).created === true, r.body);

  console.log('== 15. Email akses via Gmail SMTP (tanpa Resend, tanpa domain) ==');
  // Server SMTP palsu di localhost (plain, tanpa TLS) yang mencatat perintah
  // dan isi DATA — membuktikan klien SMTP di lib/mail.js bicara SMTP yang
  // benar: EHLO, AUTH LOGIN, MAIL/RCPT, DATA berisi link akses.
  const netMod = require('net');
  const { sendAccessEmail } = require('../lib/mail');
  let capturedData = '';
  const smtpServer = netMod.createServer((sock) => {
    let dataMode = false;
    let dataBuf = '';
    let buf = '';
    sock.write('220 fake-smtp ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\r\n')) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (dataMode) {
          if (line === '.') {
            dataMode = false;
            capturedData = dataBuf;
            dataBuf = '';
            sock.write('250 OK queued\r\n');
          } else {
            dataBuf += `${line}\r\n`;
          }
          continue;
        }
        if (/^EHLO/i.test(line)) sock.write('250-fake-smtp\r\n250 AUTH LOGIN\r\n');
        else if (/^AUTH LOGIN/i.test(line)) sock.write('334 VXNlcm5hbWU6\r\n');
        else if (line === Buffer.from('bos@gmail.test').toString('base64')) sock.write('334 UGFzc3dvcmQ6\r\n');
        else if (line === Buffer.from('apppassword16').toString('base64')) sock.write('235 OK\r\n');
        else if (/^MAIL FROM/i.test(line)) sock.write('250 OK\r\n');
        else if (/^RCPT TO/i.test(line)) sock.write('250 OK\r\n');
        else if (/^DATA/i.test(line)) { dataMode = true; sock.write('354 End data\r\n'); }
        else if (/^QUIT/i.test(line)) sock.write('221 Bye\r\n');
        else sock.write('250 OK\r\n');
      }
    });
  });
  await new Promise((res2) => smtpServer.listen(0, '127.0.0.1', res2));
  const smtpPort = smtpServer.address().port;
  process.env.GMAIL_USER = 'bos@gmail.test';
  process.env.GMAIL_APP_PASSWORD = 'apppassword16';
  process.env.GMAIL_SMTP_HOST = '127.0.0.1';
  process.env.GMAIL_SMTP_PORT = String(smtpPort);
  process.env.GMAIL_SMTP_SECURE = '0';
  const gmailRes = await sendAccessEmail({
    to: 'pembeli@example.com', name: 'Pembeli', productName: 'Studio Prompt Badai',
    link: 'https://akses.example.com/badai?k=token-gmail-test', price: 20000,
  });
  check('Gmail SMTP -> ok, provider gmail', gmailRes.ok === true && gmailRes.provider === 'gmail', JSON.stringify(gmailRes));
  check('isi email Gmail berisi link akses', capturedData.includes('/badai?k=token-gmail-test') && capturedData.includes('pembeli@example.com'));
  check('isi email Gmail berisi subjek + nama produk', capturedData.includes('Akses Studio Prompt Badai kamu sudah aktif'));
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
  delete process.env.GMAIL_SMTP_HOST;
  delete process.env.GMAIL_SMTP_PORT;
  delete process.env.GMAIL_SMTP_SECURE;
  await new Promise((res2) => smtpServer.close(res2));
  // Tanpa Gmail dan tanpa Resend -> skipped, bukan crash.
  const savedResendKey = process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_KEY;
  const noMail = await sendAccessEmail({
    to: 'x@example.com', name: '', productName: 'Studio Prompt Badai',
    link: 'https://akses.example.com/badai?k=x', price: 20000,
  });
  check('tanpa Gmail + tanpa Resend -> skipped', noMail.ok === false && noMail.skipped === true, JSON.stringify(noMail));
  process.env.RESEND_API_KEY = savedResendKey;

  console.log('== 15. Webhook: nomor HP pembeli tersimpan di record (buat kirim WA) ==');
  // Checkout sekarang wajib isi nomor HP (Required ON di lynk.id) — nomor
  // harus kesimpen di record token supaya panel admin bisa kirim link via WA.
  const payloadPhone = {
    event: 'payment.received',
    data: {
      message_action: 'SUCCESS',
      message_data: {
        createdAt: '2026-12-08T09:03:00',
        customer: { email: 'wa@example.com', name: '', phone: '6289530236950' },
        items: [{ title: 'Studio Prompt Badai', price: 100, qty: 1 }],
        refId: 'ORD-WA-1',
        totals: { customerPay: 101, grandTotal: 100 },
      },
    },
  };
  const sigPhone = crypto.createHash('sha256').update('100' + 'ORD-WA-1' + '' + 'test-merchant-key').digest('hex');
  r = await call(webhook, {
    method: 'POST', url: '/api/webhook/lynk',
    headers: { 'content-type': 'application/json', 'x-lynk-signature': sigPhone },
    body: JSON.stringify(payloadPhone),
  });
  check('webhook + nomor HP -> 200 + created', r.statusCode === 200 && JSON.parse(r.body).created === true, r.body);
  const recWa = await getStore().getByOrder('ORD-WA-1');
  check('nomor HP tersimpan di record', recWa && recWa.phone === '6289530236950', JSON.stringify(recWa));
  r = await call(admin, {
    method: 'POST', url: '/api/admin?key=test-admin-secret',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'list' }),
  });
  const rowWa = (JSON.parse(r.body).tokens || []).find((t) => t.orderId === 'ORD-WA-1');
  check('admin list menampilkan phone', rowWa && rowWa.phone === '6289530236950', r.body);
  const issNorm = await issueToken({ email: 'norm@example.com', product: 'badai', source: 'manual', phone: '0895-3023-6950' });
  check('nomor 08xx dinormalisasi ke 62', issNorm.record.phone === '6289530236950', issNorm.record.phone);

  console.log('== 16. Panel admin: template WA berparagraf + hook per produk ==');
  // Template WA hasil revisi (Raihan 09:38: kalimat lama kurang menarik dan
  // berantakan — harus berparagraf, link di baris sendiri).
  r = await call(admin, { method: 'GET', url: '/api/admin?key=test-admin-secret' });
  check('panel admin tampil (200)', r.statusCode === 200 && r.body.includes('Admin — Akses Pembeli'), r.body.slice(0, 120));
  check('template WA punya hook Badai', r.body.includes('Siap bikin badai?'));
  check('template WA punya hook Sky', r.body.includes('Siap naik ke ketinggian?'));
  check('template WA berparagraf (baris kosong antar bagian)', r.body.includes("'\\n\\nMakasih udah beli '") && r.body.includes("'\\n\\nIni link akses kamu:\\n'"));
  check('template WA: link di baris sendiri', r.body.includes("Ini link akses kamu:\\n' + link"));
  check('template WA: ajakan bookmark URL di browser (bukan bookmark WA)', r.body.includes('Bookmark link ini di browser') && r.body.includes('gampang dibuka lagi') && !r.body.includes('Simpan pesan ini'));
  check('template WA: ada CTA di akhir (balas + tag)', r.body.includes('Balas pesan ini') && r.body.includes('tag @muhjamilz'));
  check('template WA: tombol Salin link + Kirim WA ada', r.body.includes('Salin link') && r.body.includes('Kirim WA'));

  console.log(`\nHASIL: ${pass} lolos, ${fail} gagal`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
