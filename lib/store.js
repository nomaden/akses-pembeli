'use strict';
// Penyimpanan token. Dua backend:
//  - memory : Map di proses (tes lokal saja — hilang saat restart).
//  - upstash: Upstash Redis via REST API (produksi; persisten, gratis).
// Bentuk record token:
//   { token, email, product, orderId, createdAt, revoked, revokedAt,
//     emailSent, emailSentAt, source: 'manual'|'webhook', signature }
// Key Redis:
//   token:<token>              -> JSON record
//   order:<orderId>            -> token (idempotensi webhook)
//   idx:tokens                 -> SET berisi semua token (untuk list admin)
//   email:<email>:<product>    -> token terakhir (untuk lookup admin)

const TOKEN_PREFIX = 'token:';
const ORDER_PREFIX = 'order:';
const INDEX_KEY = 'idx:tokens';

function emailKey(email, product) {
  return `email:${String(email).toLowerCase()}:${product}`;
}

class MemoryStore {
  constructor() {
    this.tokens = new Map(); // token -> record
    this.orders = new Map(); // orderId -> token
    this.byEmail = new Map(); // email:product -> token
  }
  async getToken(token) { return this.tokens.get(token) || null; }
  async saveToken(rec) {
    this.tokens.set(rec.token, { ...rec });
    if (rec.orderId) this.orders.set(rec.orderId, rec.token);
    this.byEmail.set(emailKey(rec.email, rec.product), rec.token);
    return rec;
  }
  async getByOrder(orderId) {
    const t = this.orders.get(orderId);
    return t ? this.getToken(t) : null;
  }
  async getByEmailProduct(email, product) {
    const t = this.byEmail.get(emailKey(email, product));
    return t ? this.getToken(t) : null;
  }
  async listTokens() {
    return [...this.tokens.values()].sort((a, b) => b.createdAt - a.createdAt);
  }
}

class UpstashStore {
  constructor(url, token) {
    if (!url || !token) {
      throw new Error('UPSTASH_REDIS_REST_URL dan UPSTASH_REDIS_REST_TOKEN wajib diisi untuk STORE=upstash');
    }
    this.url = url.replace(/\/$/, '');
    this.token = token;
  }

  // Satu perintah REST: GET https://host/<cmd>/<arg1>/<arg2>...
  async cmd(command, ...args) {
    const path = [command, ...args.map((a) => encodeURIComponent(String(a)))].join('/');
    const res = await fetch(`${this.url}/${path}`, {
      headers: { Authorization: `Bearer ${this.token}` },
    });
    if (!res.ok) throw new Error(`Upstash ${command} gagal: HTTP ${res.status}`);
    const data = await res.json();
    if (data.error) throw new Error(`Upstash ${command} error: ${data.error}`);
    return data.result;
  }

  // Beberapa perintah sekaligus (pipeline) agar simpan token atomis-ish.
  async pipeline(commands) {
    const res = await fetch(`${this.url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
    });
    if (!res.ok) throw new Error(`Upstash pipeline gagal: HTTP ${res.status}`);
    const data = await res.json();
    if (data.error) throw new Error(`Upstash pipeline error: ${data.error}`);
    return data.map((d) => d.result);
  }

  async getToken(token) {
    const raw = await this.cmd('get', TOKEN_PREFIX + token);
    return raw ? JSON.parse(raw) : null;
  }
  async saveToken(rec) {
    const key = TOKEN_PREFIX + rec.token;
    const cmds = [
      ['set', key, JSON.stringify(rec)],
      ['sadd', INDEX_KEY, rec.token],
      ['set', emailKey(rec.email, rec.product), rec.token],
    ];
    if (rec.orderId) cmds.push(['set', ORDER_PREFIX + rec.orderId, rec.token]);
    await this.pipeline(cmds);
    return rec;
  }
  async getByOrder(orderId) {
    if (!orderId) return null;
    const t = await this.cmd('get', ORDER_PREFIX + orderId);
    return t ? this.getToken(t) : null;
  }
  async getByEmailProduct(email, product) {
    const t = await this.cmd('get', emailKey(email, product));
    return t ? this.getToken(t) : null;
  }
  async listTokens() {
    const ids = (await this.cmd('smembers', INDEX_KEY)) || [];
    const out = [];
    for (const id of ids) {
      const rec = await this.getToken(id);
      if (rec) out.push(rec);
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }
}

let singleton = null;
function getStore() {
  if (singleton) return singleton;
  const mode = (process.env.STORE || 'upstash').toLowerCase();
  if (mode === 'memory') {
    singleton = new MemoryStore();
  } else if (mode === 'upstash') {
    singleton = new UpstashStore(process.env.UPSTASH_REDIS_REST_URL, process.env.UPSTASH_REDIS_REST_TOKEN);
  } else {
    throw new Error(`STORE tidak dikenal: ${mode} (pakai 'memory' atau 'upstash')`);
  }
  return singleton;
}

module.exports = { getStore, MemoryStore, UpstashStore };
