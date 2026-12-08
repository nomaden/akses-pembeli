# Sistem Akses Per-Pembeli — Studio Prompt Badai + Sky Ladder Studio

Tiap pembeli mendapat **link unik** (`https://<host>/badai?k=<token>` atau `/sky?k=<token>`)
yang hanya berlaku untuk produk yang dia beli. Link dibuka → server mengecek
token → kalau valid, aplikasi produknya tampil; kalau tidak valid / sudah
dicabut, tampil halaman "akses ditolak" yang sopan.

Tidak ada file ZIP lagi. Produk diakses sebagai halaman web.

## Cara kerja (ringkas)

```
Pembeli bayar di lynk.id
   │  webhook "Pembayaran diterima" (lengkap: email + produk + order_id)
   ▼
POST /api/webhook/lynk  →  cek tanda tangan Merchant Key
   │  → buat token unik (256-bit acak) untuk email + produk itu
   │  → kirim email berisi link via Resend
   ▼
Pembeli klik link → GET /badai?k=... → server cek token di Redis
   │  valid → aplikasi tampil (file HTML asli, tanpa diubah)
   │  tidak valid/dicabut → halaman "Link ini tidak bisa dibuka"
```

Penerbitan **manual** juga bisa lewat panel admin (`/api/admin?key=...`):
isi email + produk → keluar link unik. Daftar akses + tombol cabut + tombol
kirim ulang email ada di halaman yang sama.

## Struktur file

```
akses-pembeli/
  vercel.json            # rewrite /badai & /sky -> /api/gate; bundel file aplikasi
  package.json           # tanpa dependensi (Node 18+ saja)
  .env.example           # daftar env var (tanpa nilai asli)
  .gitignore             # apps/ dan .env tidak ikut ke git
  scripts/sync-apps.sh   # salin file aplikasi asli ke ./apps/ sebelum deploy
  apps/                  # SALINAN build-time (badai.html, sky.html) — JANGAN diedit
  lib/
    products.js          # katalog produk + pencocokan nama produk webhook
    tokens.js            # buat token 256-bit, terbitkan, validasi, cabut
    store.js             # penyimpanan token: memory (tes) / Upstash Redis (produksi)
    mail.js              # kirim email via Resend
    lynk.js              # normalisasi payload webhook + verifikasi tanda tangan
  api/
    gate.js              # GET /badai?k= / /sky?k= — satu-satunya yang boleh membaca file aplikasi
    webhook/lynk.js      # POST webhook lynk.id — terbitkan token + kirim email otomatis
    admin.js             # panel admin: terbitkan / daftar / cabut / kirim ulang
  public/index.html      # halaman penjelasan (bukan aplikasi)
  test/run.js            # 30 uji lokal (npm test)
```

**Keamanan, poin-poin penting:**
- File aplikasi TIDAK ada di `public/` — tidak ada URL langsung yang bisa
  dilewati. Hanya `api/gate.js` yang membacanya (dibundel lewat `includeFiles`).
- Token = 32 byte acak (`crypto.randomBytes`, base64url 43 karakter). Tidak
  bisa ditebak, tidak mengandung info pembeli.
- Daftar token disimpan di Redis (Upstash), BUKAN di dalam halaman web.
- Halaman tolak selalu sama untuk semua alasan (token salah / dicabut /
  produk salah) supaya penyerang tidak bisa menebak.
- Aplikasi disajikan dengan `Cache-Control: no-store` (tidak di-cache browser).
- `ADMIN_SECRET` dan `LYNK_MERCHANT_KEY` hanya di env var Vercel, tidak di kode.
- Kejujuran soal batas: **link yang dibagikan pembeli ke orang lain tetap bisa
  dibuka sampai dicabut** — kontrolnya adalah pencabutan per-token di admin.
  Kalau nanti perlu lebih ketat (misal kunci ke perangkat), itu pengembangan
  lanjutan, bukan bagian v1 ini.

## Deploy ke Vercel (langkah demi langkah)

Yang dibutuhkan dari Raihan: **akun Vercel** (login pakai GitHub `nomaden` —
tidak perlu memberi password/OTP ke siapa pun; login dilakukan sendiri di
browser) dan akun **Upstash** + **Resend** (gratis, lihat di bawah).

1. **Siapkan repo GitHub** (sekali saja, dari komputer ini):
   ```bash
   cd ~/workspace/akses-pembeli
   npm run sync-apps        # salin file aplikasi terbaru ke ./apps/
   git init && git add -A && git commit -m "Sistem akses per-pembeli v1"
   # buat repo baru "akses-pembeli" di github.com/nomaden, lalu:
   git remote add origin https://github.com/nomaden/akses-pembeli.git
   git push -u origin main
   ```
   Catatan: folder `apps/` SENGAJA ikut ter-commit (tidak ada di `.gitignore`)
   karena Vercel membutuhkan file itu saat build (`includeFiles`). Setiap
   kali aplikasi produk berubah, jalankan `npm run sync-apps` di sini,
   lalu commit + push lagi — Vercel akan deploy ulang dengan aplikasi terbaru.
   Jangan edit file di `apps/` langsung; edit selalu file aslinya di folder
   produk, lalu sync.
2. **Import ke Vercel**: buka vercel.com → Add New → Project → pilih repo
   `nomaden/akses-pembeli` → Deploy. Framework: biarkan "Other".
3. **Isi Environment Variables** di Vercel (Project → Settings → Environment
   Variables), lalu **Redeploy**:
   | Variable | Isi |
   |---|---|
   | `STORE` | `upstash` |
   | `UPSTASH_REDIS_REST_URL` | dari dashboard Upstash (lihat bawah) |
   | `UPSTASH_REDIS_REST_TOKEN` | dari dashboard Upstash |
   | `ADMIN_SECRET` | string acak panjang (buat sendiri, misal 32 karakter) |
   | `LYNK_MERCHANT_KEY` | dari lynk.id (lihat bawah) |
   | `RESEND_API_KEY` | dari resend.com (lihat bawah) |
   | `EMAIL_FROM` | misal `Muhjamilz <akses@muhjamilz.id>` (harus domain terverifikasi) |
   | `GMAIL_USER` | alamat Gmail pengirim email akses (jalur utama sejak 2026-12-08) |
   | `GMAIL_APP_PASSWORD` | App Password 16 karakter akun Gmail di atas (BUKAN password Gmail) |
4. **Catat URL produksi** Vercel, misal `https://akses-pembeli.vercel.app`.
   Link pembeli nantinya: `https://akses-pembeli.vercel.app/badai?k=...`

### Upstash Redis (gratis)
1. Buat akun di upstash.com → Create Database → pilih **Regional**,
   region terdekat (Singapore / `ap-southeast-1`).
2. Tier gratis: 10.000 perintah/hari, 256 MB — cukup untuk puluhan pembeli.
3. Di halaman database, tab **REST API**, salin `UPSTASH_REDIS_REST_URL` dan
   `UPSTASH_REDIS_REST_TOKEN` ke env Vercel.

### Resend — pengiriman email (gratis 100 email/hari)
1. Buat akun di resend.com → API Keys → buat key → isi `RESEND_API_KEY`.
2. **PENTING — domain pengirim:** akun Resend gratis hanya boleh mengirim DARI
   domain yang sudah diverifikasi di dashboard Resend (Domains → tambah domain
   → pasang 3 record DNS). **Tanpa domain terverifikasi, Resend hanya
   mengizinkan kirim ke alamat email pemilik akun Resend itu sendiri** — jadi
   email otomatis ke pembeli TIDAK akan sampai.
   - Kalau belum ada domain: beli domain (misal `muhjamilz.id`, sekitar
     Rp100–150 ribu/tahun), verifikasi di Resend, lalu isi
     `EMAIL_FROM=Muhjamilz <akses@muhjamilz.id>`.
   - Sementara belum ada domain: alur otomatis tetap jalan sampai ke pembuatan
     token; emailnya gagal dan link bisa dikirim manual lewat WhatsApp dari
     panel admin (nomor WA pembeli ikut terkirim di webhook lynk.id).
   Alternatif email tanpa domain: SMTP Gmail dengan App Password — JALUR
   UTAMA sejak 2026-12-08 (Raihan setuju, karena pembeli tidak boleh nunggu
   link manual lewat WhatsApp). Kode di `lib/mail.js` sudah mendukungnya
   (tanpa dependensi baru, tanpa nodemailer): kalau env `GMAIL_USER` dan
   `GMAIL_APP_PASSWORD` terisi, webhook + panel admin mengirim lewat Gmail;
   kalau tidak terisi, jatuh ke Resend seperti dulu. Langkah pasang:
   1. Pilih akun Gmail pengirim (misal yang dipakai lynk.id).
   2. Di akun itu, nyalakan Verifikasi 2 langkah (Google Account -> Keamanan).
   3. Buat Sandi aplikasi: Keamanan -> Verifikasi 2 langkah -> Sandi aplikasi
      -> pilih "Mail" + perangkat apa saja -> salin 16 karakter yang muncul.
      Sandi ini BUKAN password Gmail dan tidak boleh dikirim lewat chat.
   4. Di Vercel, isi `GMAIL_USER` (alamat Gmail-nya), `GMAIL_APP_PASSWORD`
      (16 karakter, spasi boleh — kode membersihkannya), dan `EMAIL_FROM`
      (misal `Muhjamilz <alamat@gmail.com>`), lalu Redeploy.
   5. Tes: beli Rp100 — email berisi link akses harus masuk ke email pembeli
      dalam hitungan detik, dan token tercatat `emailSent: true`.
   Catatan: Gmail gratis membatasi sekitar 500 email/hari — jauh di atas
   kebutuhan toko sekarang. Kalau App Password salah, webhook tetap 200
   (token kebentuk, email gagal) dan panel admin bisa kirim ulang setelah
   env dibetulkan.

### Webhook lynk.id (supaya pembayaran → link otomatis)
1. Setelah deploy, buka lynk.id → **Settings → Integrations → Webhook**.
2. Isi **URL Webhook** dengan `https://<host-vercel>/api/webhook/lynk`
   → klik **Save URL**.
3. Setelah disimpan, halaman yang sama menampilkan **Merchant Key** → salin
   ke env Vercel `LYNK_MERCHANT_KEY` → Redeploy.
4. Klik **Test URL** di lynk.id → endpoint menjawab `{"ok":true,"test":true}`
   (cek di Vercel → Logs / Functions).
5. **PERINGATAN:** lynk.id hanya menyimpan **satu alamat webhook per akun**.
   Kalau nanti ada alat lain (misal Konektor) yang memakai webhook lynk.id,
   alamat kita akan tertimpa dan otomatisasi berhenti. Cek dulu tidak ada
   alat lain yang memakai webhook itu.

## Menerbitkan link untuk pembeli pertama

**Otomatis (kalau webhook + Resend sudah aktif):** tidak ada yang perlu
dilakukan — begitu pembayaran terverifikasi, pembeli menerima email berisi
link uniknya. Cek di panel admin bahwa tokennya muncul.

**Manual (panel admin):**
1. Buka `https://<host-vercel>/api/admin?key=<ADMIN_SECRET>`.
2. Isi email pembeli + pilih produk → **Buat link**.
3. Salin link yang muncul → kirim ke pembeli (email/WhatsApp).
4. Kalau email Resend aktif, email juga terkirim otomatis dari panel ini.

**Mencabut akses:** di panel admin, daftar akses → tombol **Cabut** pada
baris pembeli itu. Linknya langsung tidak bisa dibuka lagi.

## Yang masih butuh Raihan

1. **Akun Vercel** (login GitHub `nomaden`) + import repo + isi env var + deploy.
   Tidak ada password/OTP yang perlu diberikan ke siapa pun.
2. **Akun Upstash** (gratis) + salin REST URL/token ke Vercel.
3. **Akun Resend** (gratis) + API key. **Domain terverifikasi** kalau mau email
   otomatis benar-benar sampai ke pembeli (atau terima dulu alur manual via WA).
4. **Pasang URL webhook di lynk.id** + salin Merchant Key ke Vercel.
5. **Satu pembelian percobaan** (produk termurah / produk sendiri) untuk
   membuktikan alur ujung-ke-ujung: bayar → email/link sampai → aplikasi kebuka.
   Sampai uji ini lolos, jangan anggap otomatisasi 100% beres.

## Riset lynk.id — apa yang otomatis, apa yang belum terbukti

Sumber: FAQ tixi.digital ("Webhook transaksi sukses di Lynk", 3 Nov 2025) dan
dokumentasi Konektor.id ("Lynk.id Integration for Orders and Closing Flows",
diakses 2026-12-07). Keduanya independen dan saling menguatkan.

**TERVERIFIKASI — lynk.id punya webhook pembayaran sukses:**
- Lokasi: Settings → Integrations → Webhook; satu URL per akun.
- Setelah URL disimpan, muncul **Merchant Key**; ada tombol **Test URL** dan
  halaman **Webhook History**.
- Satu-satunya trigger: **"Pembayaran diterima"** (pembayaran sukses saja;
  checkout batal / order baru tidak dikirim).
- Payload membawa: **nama pembeli, nomor WhatsApp, email, produk, total,
  order_id**. (Sumber: "Konektor takes the buyer name, the WhatsApp number,
  the email, the product, and the total from the Lynk.id data.")
- Jadi alur **webhook → token → email** SANGAT MUNGKIN otomatis penuh.

**BELUM TERBUKTI — jangan jadikan asumsi:**
- **Bentuk JSON persis payload** (nama field) tidak ada di dokumentasi publik
  yang bisa ditemukan. Kode di `lib/lynk.js` karena itu TOLERAN: mencari
  field berdasarkan pola nama (`customer_email` / `email`, `product_name` /
  `product`, `order_id` / `orderId`, dst.) di seluruh JSON, termasuk yang
  bersarang di `data`. Payload mentah tercatat di log Vercel pada pengiriman
  pertama — dari situlah bentuk aslinya dikonfirmasi.
- **Skema tanda tangan Merchant Key** (nama header, HMAC atas apa) juga tidak
  terdokumentasi publik. Kode mencoba header umum (`x-lynk-signature`,
  `x-signature`, `x-lynk-hmac`, `x-webhook-signature`) dengan HMAC-SHA256
  atas body mentah. Kalau lynk.id ternyata tidak mengirim header tanda tangan,
  webhook tetap diproses tapi dicatat `signature: 'none'` — dan ini harus
  diperketat setelah bentuk aslinya terlihat di log. JANGAN klaim webhook
  sudah terverifikasi penuh sebelum satu pengiriman nyata tercatat.
- **Open API (api.lynk.id/v1):** ada menu API Keys di Settings → Integrations,
  tapi daftar endpoint-nya tidak ditemukan di sumber publik (dan dari catatan
  sebelumnya: tidak ada endpoint create/delete produk). **Tidak ada bukti ada
  endpoint daftar order** — jadi **polling API sebagai cadangan TIDAK bisa
  dibangun** sampai daftar endpoint itu dilihat langsung di dashboard lynk.id.
  Cadangan yang ada: panel admin manual + kirim ulang email.

**Yang otomatis vs manual (jujur):**
| Langkah | Status |
|---|---|
| lynk.id kirim notifikasi saat bayar sukses | Otomatis (webhook, terverifikasi ada) |
| Token unik dibuat per pembelian | Otomatis (kode siap; idempoten per order_id) |
| Email link ke pembeli | Otomatis **HANYA kalau** Resend + domain terverifikasi sudah aktif; kalau belum, link dibuat otomatis tapi pengiriman email gagal → kirim manual via WA dari admin |
| Verifikasi tanda tangan webhook | Best-effort (skema persis belum terdokumentasi — perketat setelah pengiriman nyata pertama) |
| Cadangan kalau webhook gagal / tidak sampai | Manual via panel admin (terbitkan link dari email pembeli) |

## Pengujian yang sudah dilakukan (lokal, 2026-12-07)

`npm test` — **30 uji, 0 gagal.** Termasuk:
- Token tiap pembeli berbeda; token Badai ≠ token Sky; token 43 karakter.
- Token valid → aplikasi tampil lengkap (200); token salah / kosong /
  produk salah → 403 + halaman tolak sopan (tanpa isi aplikasi).
- Token dicabut (langsung & lewat admin) → 403.
- Webhook: payload bersarang (`data.order_id`, `customer_email`, …) dan
  payload datar (`orderId`, `email`, …) sama-sama diproses; produk terdeteksi
  dari nama ("Studio Prompt Badai" → badai, "Sky Ladder Studio" → sky).
- Webhook ganda untuk order_id sama → token TIDAK duplikat, email TIDAK
  dikirim dua kali.
- Tanda tangan salah → 401, tanpa token. Ping "Test URL" → 200 tanpa token.
- Admin tanpa kunci → 401; dengan kunci → issue/list/revoke jalan.

Smoke test HTTP nyata (server lokal, `curl`): token valid → 200 + 88.038 byte
aplikasi Badai; token salah/tanpa token → 403; webhook via HTTP → 200 +
token Sky dibuat; email dengan API key palsu gagal dengan rapi (token tetap
tersimpan, webhook tetap 200 — admin bisa kirim ulang).

**Belum diuji (butuh akun + deploy):** pengiriman nyata dari lynk.id
(webhook asli + bentuk payload + header tanda tangan), pengiriman email
Resend ke pembeli betulan, dan deploy Vercel itu sendiri.
