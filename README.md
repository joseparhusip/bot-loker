# Job Tracker Bot

Bot Telegram buat catat lamaran kerja otomatis ke Excel.

## 1. Install Node.js
Kalau belum ada, download & install dulu dari https://nodejs.org (pilih versi LTS).

## 2. Buat Bot Telegram
1. Chat **@BotFather** di Telegram
2. Ketik `/newbot`, ikuti instruksinya
3. Copy **token** yang diberikan

## 3. Ambil Gemini API Key (gratis)
Buka https://aistudio.google.com/apikey → Create API Key

## 4. Daftar Adzuna API (gratis, buat fitur /cari)
Buka https://developer.adzuna.com/ → Register → catat `app_id` dan `app_key`

## 5. Setup Project
Buka **Command Prompt** atau **PowerShell**, lalu jalankan:

```
cd "C:\Users\HP\Documents\applications\bot"
npm install
```

## 6. Isi file .env
Rename `.env.example` jadi `.env`, lalu isi semua value-nya (token bot, gemini key, adzuna key).

## 7. Jalankan bot

```
npm start
```

Kalau muncul tulisan "Bot jalan!" berarti sukses. Buka Telegram, chat bot kamu, ketik `/start`.

## Cara Pakai
- Kirim **foto/screenshot** loker → otomatis masuk Excel
- `/cari Frontend Developer` → cari lowongan
- `/list` → lihat rekap 10 lamaran terakhir
- `/export` → download file Excel-nya

## Catatan penting
- LinkedIn & Jobstreet **tidak punya API publik resmi** untuk search job, jadi fitur `/cari`
  pakai **Adzuna API** (gratis, legal, ada data Indonesia). Kalau nanti mau tambah sumber lain
  yang open source, bisa pakai **RemoteOK API** atau **Arbeitnow API** (tanpa perlu API key).
- File Excel-nya otomatis kebuat di `applications/bot/data/applications.xlsx`
- Supaya bot bisa jalan terus (gak perlu buka terminal terus), nanti bisa pakai `pm2` atau
  di-deploy ke server kecil (Railway/Render), tinggal bilang aja kalau mau dibantu setup itu.
