'use strict';
// Katalog produk yang digate. Satu-satunya tempat nama/harga/link lynk.id ditulis.
const PRODUCTS = {
  badai: {
    id: 'badai',
    name: 'Studio Prompt Badai',
    price: 15000,
    lynkUrl: 'https://lynk.id/muhjamilz/4lr424je61mz',
    lynkSlug: '4lr424je61mz',
    appFile: 'badai.html',
    // kata kunci untuk mencocokkan field "product" dari webhook lynk.id
    keywords: ['badai'],
  },
  sky: {
    id: 'sky',
    name: 'Sky Ladder Studio',
    price: 23000,
    lynkUrl: 'https://lynk.id/muhjamilz/1lmynl9nwgge',
    lynkSlug: '1lmynl9nwgge',
    appFile: 'sky.html',
    keywords: ['sky', 'ladder'],
  },
};

function getProduct(id) {
  return PRODUCTS[id] || null;
}

// Cocokkan teks bebas (nama produk / URL produk dari webhook) ke salah satu produk.
// Mengembalikan id produk ('badai' | 'sky') atau null bila tidak cocok.
// Catatan: Studio Foto Produk adalah app GRATIS publik di /foto-produk
// (public/foto-produk.html, tanpa gate) — sengaja TIDAK ada di katalog ini,
// jadi webhook lynk.id untuk produk itu tidak menerbitkan token/email akses.
function matchProduct(text) {
  if (!text || typeof text !== 'string') return null;
  const t = text.toLowerCase();
  for (const p of Object.values(PRODUCTS)) {
    if (p.lynkSlug && t.includes(p.lynkSlug)) return p.id;
    if (p.keywords.some((k) => t.includes(k))) return p.id;
  }
  return null;
}

module.exports = { PRODUCTS, getProduct, matchProduct };
