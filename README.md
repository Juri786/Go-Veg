# Go-Veg — Panduan Membuat APK E-Commerce + Payment Gateway (Flutter, Supabase, Vercel & Midtrans)

Dokumentasi ini merangkum langkah-langkah lengkap untuk membangun, menghubungkan, men-deploy, dan mem-build file `.apk` **Go-Veg** yang terintegrasi dengan **Midtrans Sandbox** dan **Supabase**.

---

## Arsitektur Singkat

```text
Aplikasi Android (Flutter + Provider)
   ├── Login/Register      ──▶ Firebase Auth
   ├── Katalog Sayur       ──▶ REST API / Supabase
   ├── Buat Order & Bayar  ──▶ Backend BE-2 (Node.js di Vercel)
   │                              ├── Buat Order   ──▶ Supabase (public.orders)
   │                              ├── Buat Snap    ──▶ Midtrans Snap API (10 menit expiry)
   │                              └── Simpan Snap  ──▶ Supabase (public.payments)
   └── Browser HP (Snap)   ──▶ Midtrans Payment Page
                                  └── Webhook HTTP POST (SHA-512)
                                         ──▶ Backend BE-2 (/api/payments/webhook)
                                                ──▶ RPC apply_paid_order() di Supabase
```

---

## Prasyarat Tools & Akun

1. **Flutter SDK** (`>= 3.11`)
2. **Android SDK** (`cmdline-tools`, `platform-tools`, `platforms;android-36/37`, `build-tools;36/37`) — dapat dipasang minimal CLI tanpa perlu Android Studio penuh
3. **Node.js `>= 20`** untuk menjalankan & menguji backend BE-2
4. **Akun Supabase** (skema database dari BE-1 di folder `supabase/migrations/`)
5. **Akun Midtrans Sandbox** (`dashboard.sandbox.midtrans.com`) untuk mendapatkan `MIDTRANS_SERVER_KEY`
6. **Akun Vercel** (untuk hosting backend Node.js gratis tanpa kartu kredit)

---

## Langkah 1 — Siapkan Database Supabase (Skema BE-1)

Pastikan migrasi SQL di folder `supabase/migrations/` sudah diterapkan ke proyek Supabase:
- `20261128050047_schema.sql`: tabel `profiles`, `categories`, `products`, `orders`, `order_items`, `payments`.
- `20261128050050_rls.sql`: kebijakan Row Level Security (RLS).
- `20261128050256_create_order.sql`: fungsi RPC `create_order` dan `apply_paid_order(p_order_id)`.

Catat 3 nilai berikut dari **Supabase Dashboard -> Project Settings -> API**:
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY` (publishable key untuk aplikasi Flutter)
- `SUPABASE_SERVICE_ROLE_KEY` (secret key khusus backend, **jangan dimasukkan ke Flutter/GitHub**)

---

## Langkah 2 — Siapkan Backend Payment Gateway (`backend/`)

Backend Node.js zero-dependency berada di folder `backend/` (dokumentasi endpoint detail ada di [backend/README.md](backend/README.md)):

1. Salin template environment untuk pengujian lokal:
   ```powershell
   Copy-Item backend\.env.example backend\.env
   ```
2. Endpoint utama backend:
   - `GET /api/health` — cek status server (`storage_mode`, `midtrans_mode`)
   - `POST /api/dev/orders` — membuat order `PENDING` (aktif di mode local atau non-production Sandbox)
   - `POST /api/payments/create` — memanggil Midtrans Snap API (expiry 10 menit, mendukung `enabled_payments`) & menyimpan ke `public.payments`
   - `POST /api/payments/webhook` — memverifikasi `signature_key` SHA-512 Midtrans, memvalidasi `gross_amount`, dan memanggil `apply_paid_order` jika `PAID`
   - `GET /api/payments/:orderId/status?sync=true` — sinkronisasi status transaksi ke Midtrans Status API & Supabase
3. Jalankan unit test backend sebelum deploy:
   ```powershell
   cd backend
   npm test
   ```

---

## Langkah 3 — Deploy Backend ke Vercel

Folder `backend/` sudah memiliki [backend/api/index.js](backend/api/index.js), [backend/vercel.json](backend/vercel.json), dan [backend/.vercelignore](backend/.vercelignore) agar berjalan sebagai Vercel Serverless Functions:

1. Login dan deploy pertama dari folder `backend/`:
   ```powershell
   cd backend
   vercel login
   vercel --prod
   ```
2. Buka dashboard proyek di **vercel.com -> Settings -> Environment Variables**, tambahkan 6 variabel berikut untuk **Production**:
   - `STORAGE_MODE` = `supabase`
   - `MIDTRANS_MODE` = `sandbox`
   - `MIDTRANS_IS_PRODUCTION` = `false`
   - `MIDTRANS_SERVER_KEY` = `SB-Mid-server-REPLACE_WITH_YOUR_KEY` *(Secret)*
   - `SUPABASE_URL` = `https://<project-ref>.supabase.co`
   - `SUPABASE_SERVICE_ROLE_KEY` = `sb_secret_REPLACE_WITH_YOUR_KEY` *(Secret)*
3. Jalankan ulang `vercel --prod` agar Environment Variables aktif, lalu verifikasi di browser:
   ```text
   https://<domain-vercel-kamu>/api/health
   ```
   Pastikan respons JSON menampilkan `"storage_mode":"supabase"` dan `"midtrans_mode":"sandbox"`.

---

## Langkah 4 — Pasang Webhook Notification URL di Midtrans

1. Buka **dashboard.sandbox.midtrans.com**.
2. Masuk ke **Settings -> Payment -> Notification URL**.
3. Isi **Payment notification URL** dengan:
   ```text
   https://<domain-vercel-kamu>/api/payments/webhook
   ```
4. Klik **Save**.

---

## Langkah 5 — Konfigurasi Aplikasi Flutter (`Go-Veg`)

1. Salin `.env.example` menjadi `.env` di root proyek dan isi URL backend Vercel:
   ```env
   BASE_URL=https://api-mobile.dnccudinus.org
   SUPABASE_URL=https://<project-ref>.supabase.co
   SUPABASE_ANON_KEY=sb_publishable_REPLACE_WITH_YOUR_KEY
   BE2_BASE_URL=https://<domain-vercel-kamu>
   ```
2. Pastikan konfigurasi Android sudah siap di `android/app/src/main/AndroidManifest.xml`:
   - Izin `<uses-permission android:name="android.permission.INTERNET" />`
   - Blok `<queries>` untuk skema `https` dan `http` agar `url_launcher` dapat membuka halaman Midtrans Snap
   - `android:label="Go-Veg"` untuk nama aplikasi saat terpasang di HP
3. Pembayaran di [lib/feature/payment/payment_screen.dart](lib/feature/payment/payment_screen.dart) dan [lib/providers/payment_provider.dart](lib/providers/payment_provider.dart) otomatis mengirimkan `enabled_payments` sesuai pilihan metode di APK (`QRIS`, VA `BCA`/`BNI`/`Mandiri`/`BRI`, maupun e-wallet `GoPay`/`OVO`/`DANA`/`ShopeePay`).

---

## Langkah 6 — Verifikasi & Build Release APK

Jalankan perintah berikut dari root folder proyek:

```powershell
flutter pub get
flutter analyze --no-pub --no-fatal-infos
flutter test --no-pub test/providers_test.dart
flutter build apk --release --dart-define-from-file=.env
```

> **Penting:** Flag `--dart-define-from-file=.env` **wajib** disertakan saat build agar nilai `BE2_BASE_URL`, `SUPABASE_URL`, dan `SUPABASE_ANON_KEY` tertanam ke dalam APK release.

File APK siap pakai akan dihasilkan di:
```text
build/app/outputs/flutter-apk/app-release.apk
```

---

## Cara Install & Simulasi Pembayaran Sandbox di HP

1. Kirim `app-release.apk` ke HP (misalnya via WhatsApp Document) lalu install. *(Jika muncul peringatan Play Protect karena APK menggunakan debug signing key, pilih **Tetap instal**)*.
2. Buka aplikasi **Go-Veg**, lalu buat akun lewat tab **Daftar** menggunakan email dan kata sandi (minimal 6 karakter).
3. Tambahkan sayur ke keranjang -> Checkout -> pilih metode pembayaran -> tekan **Bayar**.
4. Halaman **Midtrans Sandbox** akan terbuka sesuai metode yang kamu pilih.
5. Untuk mengetes pembayaran berhasil di mode Sandbox, salin kode bayar / VA / QRIS dari halaman Midtrans ke **Midtrans Sandbox Simulator** (`https://simulator.sandbox.midtrans.com`), lakukan simulasi bayar, lalu kembali ke **Go-Veg** dan tekan **Saya Sudah Bayar**.
