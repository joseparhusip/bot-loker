require('dotenv').config();
const { Telegraf } = require('telegraf');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const Tesseract = require('tesseract.js');
const sharp = require('sharp');
const { PDFParse } = require('pdf-parse');

const excelHandler = require('./excelHandler');
const geminiHandler = require('./geminiHandler');
const jobSearch = require('./jobSearch');
const { STATUS_LIST } = require('./statusHelper');
const { sendBackupNow, setupDailyBackup } = require('./backup');
const { setupReminders } = require('./reminder');

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ADZUNA_APP_ID = process.env.ADZUNA_APP_ID;
const ADZUNA_APP_KEY = process.env.ADZUNA_APP_KEY;
const BACKUP_CHAT_ID = process.env.BACKUP_CHAT_ID;

const pendingActions = new Map();
const awaitingInput = new Map();

function makeToken() {
  return Math.random().toString(36).slice(2, 9);
}

const KNOWN_PLATFORMS = ['Glints', 'LinkedIn', 'Jobstreet', 'Upwork', 'Indeed', 'Kalibrr'];

function detectPlatformFromText(text) {
  const lower = String(text || '').toLowerCase();
  const found = KNOWN_PLATFORMS.find((p) => lower.includes(p.toLowerCase()));
  if (found) return found;
  // "Lamaran Cepat" adalah istilah quick-apply yang umum dipakai Jobstreet
  if (lower.includes('lamaran cepat')) return 'Jobstreet';
  return 'Edit Manual';
}

// Baris-baris "sampah" yang sering muncul di kartu lowongan (badge, tombol, label sistem)
// dan HAMPIR TIDAK PERNAH jadi nama posisi/perusahaan asli, jadi aman difilter.
const NOISE_PATTERNS = [
  /glints/i, /taploker/i, /linkedin/i, /lamaran cepat/i, /^simpan$/i, /^lamar/i,
  /message/i, /penuh waktu/i, /full time/i, /people you can reach/i, /about the job/i,
  /responsibilities/i, /diposting/i, /pelamar/i, /kerja di lokasi/i, /minimal sarjana/i,
  /pengalaman kurang/i, /^magang/i, /mengklik lamar/i, /respons dikelola/i,
  /pengiklan anonim/i, /lowongan ini telah ditutup/i, /lihat lowongan lainnya/i,
  /perusahaan tidak menampilkan gaji/i
];

const LOKASI_KEYWORDS = [
  'jakarta', 'bandung', 'surabaya', 'medan', 'semarang', 'yogyakarta', 'denpasar',
  'bali', 'bekasi', 'tangerang', 'depok', 'bogor', 'makassar', 'palembang', 'malang',
  'sekitarnya'
];

// Nebak Posisi/Perusahaan/Lokasi dari urutan baris teks OCR. Ini heuristik berbasis
// pola tata letak tiap platform, BUKAN pemahaman AI atas gambar — jadi hasilnya
// selalu ditandai sebagai tebakan (kecuali info yang eksplisit kebaca, misal
// "Pengiklan Anonim" yang emang teks asli, bukan tebakan).
function guessJobFieldsFromOcrText(rawText, platform) {
  const lines = String(rawText || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const isNoise = (l) => NOISE_PATTERNS.some((re) => re.test(l));
  const isLokasi = (l) => LOKASI_KEYWORDS.some((k) => l.toLowerCase().includes(k));

  const result = { posisi: null, perusahaan: null, lokasi: null, perusahaanCertain: false };

  // "Pengiklan Anonim" itu info yang beneran kebaca, bukan tebakan
  if (lines.some((l) => /pengiklan anonim/i.test(l))) {
    result.perusahaan = 'Pengiklan Anonim';
    result.perusahaanCertain = true;
  }

  const lokasiLine = lines.find((l) => isLokasi(l));
  if (lokasiLine) result.lokasi = lokasiLine;

  const meaningfulLines = lines.filter((l) => !isNoise(l) && !isLokasi(l) && l.length > 2);

  if (platform === 'LinkedIn') {
    // Pola LinkedIn: nama perusahaan (kecil) duluan, judul (besar) di baris berikutnya
    if (meaningfulLines.length >= 2) {
      if (!result.perusahaan) result.perusahaan = meaningfulLines[0];
      result.posisi = meaningfulLines[1];
    } else if (meaningfulLines.length === 1) {
      result.posisi = meaningfulLines[0];
    }
  } else {
    // Pola umum (Glints, Jobstreet, dll): judul posisi biasanya baris pertama.
    // Perusahaan sengaja TIDAK ditebak di pola ini — resiko salah pilih baris
    // (badge verifikasi, kategori, dll) lebih besar daripada manfaatnya.
    if (meaningfulLines.length >= 1) result.posisi = meaningfulLines[0];
  }

  return result;
}

// Upscale gambar kecil, ubah ke grayscale, naikin kontras, dan sharpen —
// screenshot yang dikirim ke bot Telegram biasanya udah dikompres kecil,
// jadi teksnya buram dan Tesseract susah bacanya kalau dipakai mentah-mentah.
async function preprocessImageForOcr(imageBuffer) {
  try {
    const metadata = await sharp(imageBuffer).metadata();
    const targetWidth = metadata.width && metadata.width < 1600 ? 1600 : metadata.width;

    return await sharp(imageBuffer)
      .resize({ width: targetWidth })
      .grayscale()
      .normalize()
      // Median blur ringan buat buang noise JPEG/kompresi Telegram sebelum
      // sharpen, biar sharpen-nya gak ikut mempertajam noise-nya juga.
      .median(1)
      .sharpen({ sigma: 1.2 })
      // Threshold jadi hitam-putih murni (binarization). Ini teknik standar
      // buat naikin akurasi Tesseract di teks UI (kontras tinggi, font tipis),
      // karena mesinnya makin gampang misahin teks dari background begitu
      // gray-area di antaranya dihilangin.
      .threshold(150)
      .toBuffer();
  } catch (err) {
    console.error('Gagal preprocess gambar buat OCR, pakai gambar asli:', err.message);
    return imageBuffer;
  }
}

function storePendingData(data) {
  const token = makeToken();
  pendingActions.set(token, data);
  setTimeout(() => pendingActions.delete(token), 10 * 60 * 1000);
  return token;
}

if (!BOT_TOKEN) {
  console.error('TELEGRAM_BOT_TOKEN belum diisi di .env!');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);

// PENTING: tanpa ini, error yang gak ke-catch di dalam satu handler
// (command/action/dll) bakal bikin SELURUH proses bot crash total
// (defaultnya Telegraf cuma log terus rethrow errornya).
// Dengan bot.catch() di sini, error cukup dicatat & dibalas ke user,
// bot tetap jalan buat semua user lain.
bot.catch((err, ctx) => {
  console.error(`Error saat proses update (${ctx.updateType}):`, err.message);
  try {
    if (ctx.chat) {
      ctx.reply('Waduh, ada error sistem pas proses ini. Coba ulangi lagi ya.').catch(() => {});
    }
  } catch (_) {}
});

bot.start((ctx) => {
  ctx.reply(
    `Halo! Selamat datang di chat bot untuk loker.\n\n` +
    `Bot ini dibuat oleh Jose Elio Parhusip. Jangan lupa follow IG gua yaaaa ehehehehe: https://www.instagram.com/joseparhusip_/\n\n` +
    `Kirim dokumen CV kamu (format PDF) agar AI bisa membaca profilmu.\n` +
    `Kirim foto/screenshot loker otomatis dicatat ke Excel.\n\n` +
    `Ketik /cari untuk mencari lowongan kerja spesifik.\n` +
    `Ketik /list untuk lihat rekap lamaran.\n` +
    `Ketik /detail <no> untuk lihat detail lengkap 1 lamaran.\n` +
    `Ketik /stats untuk melihat analisa lamaran.\n` +
    `Ketik /update untuk update data lamaran dengan tombol.\n` +
    `Ketik /hapus untuk hapus lamaran dengan aman.\n` +
    `Ketik /coverletter <no> untuk buat pesan intro otomatis dari CV.\n` +
    `Ketik /cv untuk cek status CV yang tersimpan.\n` +
    `Ketik /hapuscv untuk hapus CV yang tersimpan.\n` +
    `Ketik /export untuk download file Excel kamu.\n` +
    `Ketik /backup untuk backup ke channel.\n` +
    `Ketik /hapuschat untuk membersihkan sesi chat dengan bot.\n\n` +
    `Catatan: kalau kirim CV PDF baru, CV lama otomatis diganti (tidak ada duplikat).`
  );
});

bot.on('document', async (ctx) => {
  try {
    const doc = ctx.message.document;
    if (doc.mime_type !== 'application/pdf') {
      return ctx.reply('Tolong kirim file CV dalam format PDF ya biar bisa dibaca.');
    }

    const processingMsg = await ctx.reply('Sedang mengekstrak teks dari CV kamu...');
    const fileLink = await ctx.telegram.getFileLink(doc.file_id);
    
    const res = await axios.get(fileLink.href, { responseType: 'arraybuffer' });
    const pdfBuffer = Buffer.from(res.data); 
    
    const parser = new PDFParse({ data: pdfBuffer });
    const pdfData = await parser.getText();
    await parser.destroy();
    const cvText = pdfData.text;

    const cvPath = path.join(excelHandler.DATA_DIR, `cv_${ctx.from.id}.txt`);
    const isReplace = fs.existsSync(cvPath);
    fs.writeFileSync(cvPath, cvText);

    const successMsg = isReplace
      ? 'Mantap! CV lama kamu otomatis diganti dengan yang baru (tidak ada duplikat). Sekarang kalau pakai command /coverletter, hasilnya bakal ngambil data dari CV terbaru ini.'
      : 'Mantap! CV berhasil disimpan. Sekarang kalau pakai command /coverletter, hasilnya bakal ngambil data dari CV ini.';

    await ctx.telegram.editMessageText(
      ctx.chat.id, 
      processingMsg.message_id, 
      null, 
      successMsg
    );
  } catch (err) {
    console.error('Error saat parse PDF:', err);
    ctx.reply('Gagal membaca file CV. Terjadi kesalahan sistem saat mengekstrak teks.');
  }
});

bot.on('photo', async (ctx) => {
  try {
    const processingMsg = await ctx.reply('Sabar lagi gua proses ye bray 🔥');

    const photos = ctx.message.photo;
    const fileId = photos[photos.length - 1].file_id;
    const fileLink = await ctx.telegram.getFileLink(fileId);

    const imageRes = await axios.get(fileLink.href, { responseType: 'arraybuffer' });
    const imageBuffer = Buffer.from(imageRes.data);
    const base64Image = imageBuffer.toString('base64');

    let jobInfo;

    try {
      jobInfo = await geminiHandler.extractJobInfoFromImage(base64Image, GEMINI_API_KEY);
    } catch (geminiErr) {
      console.error('Gemini error/limit, fallback ke OCR lokal:', geminiErr.message);
      const alasan = geminiHandler.isQuotaExceededError(geminiErr)
        ? 'kuota harian AI (Gemini) habis'
        : 'AI utama (Gemini) sedang tidak bisa diakses';
      await ctx.telegram.editMessageText(
        ctx.chat.id, 
        processingMsg.message_id, 
        null, 
        `PERHATIAN: ${alasan}. Beralih ke OCR lokal (mode cadangan). Hasilnya kurang rapi, teks mentah akan disimpan di Catatan dan kamu WAJIB isi manual field Posisi/Perusahaan/Lokasi setelah data disimpan.`
      );
      
      const ocrBuffer = await preprocessImageForOcr(imageBuffer);
      const { data: { text } } = await Tesseract.recognize(ocrBuffer, 'eng+ind', {
        // PSM 6 = anggap gambar sebagai satu blok teks yang seragam. Lebih cocok
        // buat screenshot kartu loker (banyak baris judul/label berdempetan) daripada
        // PSM default (3) yang kadang salah nebak segmentasi kolom/blok di UI padat.
        tessedit_pageseg_mode: '6'
      });
      const trimmedText = text.trim();
      const detectedPlatform = detectPlatformFromText(trimmedText);
      const guess = guessJobFieldsFromOcrText(trimmedText, detectedPlatform);

      const tagIfGuess = (value) => value || 'Edit Manual';

      jobInfo = {
        platform: detectedPlatform,
        posisi: tagIfGuess(guess.posisi),
        perusahaan: tagIfGuess(guess.perusahaan),
        lokasi: tagIfGuess(guess.lokasi),
        link: '-',
        catatan: trimmedText.replace(/\n/g, ' ').substring(0, 400) + (trimmedText.length > 400 ? '...' : ''),
        isOcrFallback: true
      };
    }

    const rows = await excelHandler.getAllApplications(ctx.from.id);
    const isDuplicate = rows.find(r => 
      r[3] !== '-' && r[4] !== '-' &&
      r[3].toLowerCase() === jobInfo.posisi.toLowerCase() && 
      r[4].toLowerCase() === jobInfo.perusahaan.toLowerCase()
    );

    if (isDuplicate && !jobInfo.isOcrFallback) {
      try {
        await ctx.telegram.deleteMessage(ctx.chat.id, processingMsg.message_id);
      } catch (e) {}
      
      return ctx.reply(
        `HALO ADA DUPLIKAT NIH!\n\n` +
        `Data lamaran untuk posisi ${jobInfo.posisi} di perusahaan ${jobInfo.perusahaan} sudah pernah kamu simpan sebelumnya (tercatat di No. ${isDuplicate[0]}).\n\n` +
        `Sistem membatalkan penyimpanan ini biar data Excel kamu gak dobel.`
      );
    }
    
    try {
      await ctx.telegram.deleteMessage(ctx.chat.id, processingMsg.message_id);
    } catch (e) {}

    const token = storePendingData({ type: 'save_job', jobInfo, userId: ctx.from.id });

    const confirmText = jobInfo.isOcrFallback
      ? `MODE CADANGAN (OCR lokal) — AI utama sedang limit, jadi data di bawah ini hasil TEBAKAN dari OCR lokal (belum tentu benar), WAJIB dicek ulang:\n\n` +
        `Posisi: ${jobInfo.posisi}\n` +
        `Perusahaan: ${jobInfo.perusahaan}\n` +
        `Lokasi: ${jobInfo.lokasi}\n` +
        `Platform: ${jobInfo.platform}\n` +
        `Link: ${jobInfo.link}\n\n` +
        `Kalau disimpan, setelahnya kamu WAJIB langsung /update buat isi Posisi, Perusahaan & Lokasi yang bener. Nanti bot bakal ingetin lagi begitu data ini kesimpan.`
      : `Apakah data ini sudah benar?\n\n` +
        `Posisi: ${jobInfo.posisi}\n` +
        `Perusahaan: ${jobInfo.perusahaan}\n` +
        `Lokasi: ${jobInfo.lokasi}\n` +
        `Platform: ${jobInfo.platform}\n` +
        `Link: ${jobInfo.link}\n\n` +
        `Gunakan tombol /update nanti untuk merapikan data ini.`;

    await ctx.reply(confirmText, {
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Ya, Simpan ke Excel', callback_data: `saveyes_${token}` }],
          [{ text: 'Batal / Data Salah', callback_data: `cancel_${token}` }]
        ]
      }
    });

  } catch (err) {
    console.error(err);
    ctx.reply('Gagal memproses gambar. Pastikan gambarnya jelas ya.');
  }
});

bot.action(/^saveyes_(.+)$/, async (ctx) => {
  const token = ctx.match[1];
  const pending = pendingActions.get(token);
  
  if (!pending || pending.type !== 'save_job' || pending.userId !== ctx.from.id) {
    return ctx.answerCbQuery('Sesi konfirmasi sudah habis atau tidak valid.');
  }
  
  pendingActions.delete(token);
  
  try {
    const no = await excelHandler.addApplication(ctx.from.id, {
      platform: pending.jobInfo.platform,
      posisi: pending.jobInfo.posisi,
      perusahaan: pending.jobInfo.perusahaan,
      lokasi: pending.jobInfo.lokasi,
      link: pending.jobInfo.link,
      catatan: pending.jobInfo.catatan || '',
      status: 'Applied'
    });
    
    await ctx.editMessageText(`Berhasil dicatat ke Excel! (No. ${no})\nPosisi: ${pending.jobInfo.posisi} @ ${pending.jobInfo.perusahaan}`);

    if (pending.jobInfo.isOcrFallback) {
      const colToken = storePendingData({ type: 'select_col', no, userId: ctx.from.id });
      const keyboard = [
        [{ text: 'Posisi', callback_data: `updcol_Posisi_${colToken}` }, { text: 'Perusahaan', callback_data: `updcol_Perusahaan_${colToken}` }],
        [{ text: 'Lokasi', callback_data: `updcol_Lokasi_${colToken}` }, { text: 'Platform', callback_data: `updcol_Platform_${colToken}` }],
        [{ text: 'Nanti aja', callback_data: `cancel_${colToken}` }]
      ];
      await ctx.reply(
        `Data No. ${no} ini hasil mode cadangan OCR (ada yang cuma tebakan, ada yang mungkin masih "Edit Manual"). Yuk langsung cek & rapikan sekarang — pilih kolom yang mau diisi:`,
        { reply_markup: { inline_keyboard: keyboard } }
      );
    }
  } catch (e) {
    await ctx.editMessageText('Gagal menyimpan ke Excel.');
  }
});

bot.command('list', async (ctx) => {
  try {
    const rows = await excelHandler.getAllApplications(ctx.from.id);
    if (!rows.length) return ctx.reply('Belum ada data lamaran di file kamu.');

    let msg = `Rekap Lamaran Kamu (${rows.length} total):\n\n`;
    rows.slice(-10).forEach((r) => {
      msg += `No. ${r[0]} — ${r[3]} @ ${r[4]}\nStatus: ${r[7]}\n\n`;
    });
    msg += `(Menampilkan max 10 data terakhir, pakai /export buat lihat semua)`;

    ctx.reply(msg);
  } catch (err) {
    console.error(err);
    ctx.reply('Gagal ambil data.');
  }
});

bot.command('detail', async (ctx) => {
  const parts = ctx.message.text.split(' ');
  const no = parts[1];

  if (!no || isNaN(Number(no))) {
    return ctx.reply('Format: /detail <no_lamaran>\nContoh: /detail 3\nKetik /list untuk melihat nomor lamaran.');
  }

  try {
    const existing = await excelHandler.getApplicationByNo(ctx.from.id, no);
    if (!existing) {
      return ctx.reply(`Lamaran No. ${no} tidak ditemukan.`);
    }

    const v = existing.values;
    const msg =
      `Detail Lamaran No. ${v[0]}\n\n` +
      `Tanggal Apply: ${v[1] || '-'}\n` +
      `Platform: ${v[2] || '-'}\n` +
      `Posisi: ${v[3] || '-'}\n` +
      `Perusahaan: ${v[4] || '-'}\n` +
      `Lokasi: ${v[5] || '-'}\n` +
      `Link Loker: ${v[6] || '-'}\n` +
      `Status: ${v[7] || '-'}\n` +
      `Catatan: ${v[8] || '-'}`;

    ctx.reply(msg);
  } catch (err) {
    console.error(err);
    ctx.reply('Gagal ambil detail data.');
  }
});

bot.command('update', async (ctx) => {
  try {
    const rows = await excelHandler.getAllApplications(ctx.from.id);
    if (!rows.length) return ctx.reply('Belum ada data buat di-update.');

    const recentRows = rows.slice(-5);
    const keyboard = recentRows.map(r => {
      const token = storePendingData({ type: 'select_update', no: r[0], userId: ctx.from.id });
      return [{ text: `No. ${r[0]}: ${r[3]} @ ${r[4]}`, callback_data: `updsel_${token}` }];
    });

    ctx.reply('Pilih lamaran yang datanya mau di-update:', {
      reply_markup: { inline_keyboard: keyboard }
    });
  } catch (err) {
    ctx.reply('Gagal menyiapkan update.');
  }
});

bot.action(/^updsel_(.+)$/, async (ctx) => {
  const token = ctx.match[1];
  const pending = pendingActions.get(token);

  if (!pending || pending.type !== 'select_update' || pending.userId !== ctx.from.id) {
    return ctx.answerCbQuery('Sesi sudah habis, ketik /update lagi.');
  }

  const colToken = storePendingData({ type: 'select_col', no: pending.no, userId: ctx.from.id });

  const keyboard = [
    [{ text: 'Posisi', callback_data: `updcol_Posisi_${colToken}` }, { text: 'Perusahaan', callback_data: `updcol_Perusahaan_${colToken}` }],
    [{ text: 'Platform', callback_data: `updcol_Platform_${colToken}` }, { text: 'Lokasi', callback_data: `updcol_Lokasi_${colToken}` }],
    [{ text: 'Link', callback_data: `updcol_Link_${colToken}` }, { text: 'Catatan', callback_data: `updcol_Catatan_${colToken}` }],
    [{ text: 'Status', callback_data: `updcol_Status_${colToken}` }],
    [{ text: 'Batal', callback_data: `cancel_${token}` }]
  ];

  await ctx.editMessageText(`Sip, untuk lamaran No. ${pending.no}, kolom mana yang mau diupdate?`, {
    reply_markup: { inline_keyboard: keyboard }
  });
});

bot.action(/^updcol_(.+?)_(.+)$/, async (ctx) => {
  const field = ctx.match[1];
  const token = ctx.match[2];
  const pending = pendingActions.get(token);

  if (!pending || pending.type !== 'select_col' || pending.userId !== ctx.from.id) {
    return ctx.answerCbQuery('Sesi sudah habis.');
  }

  if (field === 'Status') {
    const statusKeyboard = [];
    let tempRow = [];
    STATUS_LIST.forEach((status, i) => {
      const statToken = storePendingData({ type: 'do_update', no: pending.no, field, status, userId: ctx.from.id });
      tempRow.push({ text: status, callback_data: `updstat_${statToken}` });
      if (tempRow.length === 2 || i === STATUS_LIST.length - 1) {
        statusKeyboard.push(tempRow);
        tempRow = [];
      }
    });
    statusKeyboard.push([{ text: 'Batal', callback_data: `cancel_${token}` }]);

    await ctx.editMessageText(`Pilih status baru untuk lamaran No. ${pending.no}:`, {
      reply_markup: { inline_keyboard: statusKeyboard }
    });
  } else {
    awaitingInput.set(ctx.from.id, { no: pending.no, field: field });
    await ctx.editMessageText(`Silakan ketik teks nilai baru untuk kolom ${field} pada lamaran No. ${pending.no}:\n\n(Atau ketik batal untuk membatalkan)`);
  }
});

bot.action(/^updstat_(.+)$/, async (ctx) => {
  const token = ctx.match[1];
  const pending = pendingActions.get(token);

  if (!pending || pending.type !== 'do_update' || pending.userId !== ctx.from.id) {
    return ctx.answerCbQuery('Sesi sudah habis.');
  }
  
  pendingActions.delete(token);

  try {
    const updated = await excelHandler.updateField(ctx.from.id, pending.no, 'Status', pending.status);
    if (updated) {
      await ctx.editMessageText(`Kolom Status berhasil diupdate!\n\nNo. ${pending.no} — ${updated.posisi} @ ${updated.perusahaan}\nStatus baru: ${pending.status}`);
    } else {
      await ctx.editMessageText('Gagal update, data tidak ditemukan.');
    }
  } catch (e) {
    await ctx.editMessageText('Terjadi kesalahan saat menyimpan status.');
  }
});

bot.command('hapus', async (ctx) => {
  try {
    const rows = await excelHandler.getAllApplications(ctx.from.id);
    if (!rows.length) return ctx.reply('Belum ada data buat dihapus.');

    const recentRows = rows.slice(-5);
    const keyboard = recentRows.map(r => {
      const token = storePendingData({ type: 'select_delete', no: r[0], desc: `${r[3]} @ ${r[4]}`, userId: ctx.from.id });
      return [{ text: `Hapus No. ${r[0]}: ${r[3]}`, callback_data: `delsel_${token}` }];
    });

    ctx.reply('Pilih lamaran yang mau dihapus (hati-hati ya):', {
      reply_markup: { inline_keyboard: keyboard }
    });
  } catch (err) {
    ctx.reply('Gagal menyiapkan penghapusan.');
  }
});

bot.action(/^delsel_(.+)$/, async (ctx) => {
  const token = ctx.match[1];
  const pending = pendingActions.get(token);

  if (!pending || pending.type !== 'select_delete' || pending.userId !== ctx.from.id) {
    return ctx.answerCbQuery('Sesi sudah habis, ketik /hapus lagi.');
  }

  const confirmToken = storePendingData({ type: 'do_delete', no: pending.no, userId: ctx.from.id });

  await ctx.editMessageText(`Yakin mau hapus data ini secara permanen?\nNo. ${pending.no} - ${pending.desc}`, {
    reply_markup: {
      inline_keyboard: [
        [{ text: 'Ya, Hapus', callback_data: `delconf_${confirmToken}` }],
        [{ text: 'Batal', callback_data: `cancel_${token}` }]
      ]
    }
  });
});

bot.action(/^delconf_(.+)$/, async (ctx) => {
  const token = ctx.match[1];
  const pending = pendingActions.get(token);

  if (!pending || pending.type !== 'do_delete' || pending.userId !== ctx.from.id) {
    return ctx.answerCbQuery('Sesi sudah habis.');
  }
  
  pendingActions.delete(token);

  try {
    const deleted = await excelHandler.deleteApplication(ctx.from.id, pending.no);
    if (deleted) {
      await ctx.editMessageText(`Berhasil dihapus!\n${deleted.posisi} @ ${deleted.perusahaan}\nNomor urut otomatis dirapikan kembali.`);
    } else {
      await ctx.editMessageText('Gagal menghapus, data tidak ditemukan.');
    }
  } catch (e) {
    await ctx.editMessageText('Terjadi kesalahan saat menghapus data.');
  }
});

bot.action(/^cancel_(.+)$/, async (ctx) => {
  const token = ctx.match[1];
  pendingActions.delete(token);

  // Kalau tombol yang dipencet udah lama banget (basi), Telegram bisa nolak
  // dengan "query is too old". Ini bukan error fatal — cukup diabaikan,
  // gak perlu sampe bikin proses bot crash.
  try {
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('answerCbQuery gagal (kemungkinan query basi):', e.message);
  }

  try {
    await ctx.editMessageText('Aksi dibatalkan.');
  } catch (e) {
    console.error('editMessageText gagal (kemungkinan pesan/query basi):', e.message);
  }
});

bot.command('cv', async (ctx) => {
  const cvPath = path.join(excelHandler.DATA_DIR, `cv_${ctx.from.id}.txt`);
  if (fs.existsSync(cvPath)) {
    const stat = fs.statSync(cvPath);
    const tanggal = stat.mtime.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
    ctx.reply(`CV kamu tersimpan (terakhir diupdate: ${tanggal}).\nMau ganti? Tinggal kirim ulang file PDF CV yang baru, otomatis akan menggantikan yang lama.\nMau hapus? Ketik /hapuscv.`);
  } else {
    ctx.reply('Belum ada CV yang tersimpan. Kirim file PDF CV kamu ke chat ini ya.');
  }
});

bot.command('hapuscv', async (ctx) => {
  const cvPath = path.join(excelHandler.DATA_DIR, `cv_${ctx.from.id}.txt`);
  if (!fs.existsSync(cvPath)) {
    return ctx.reply('Belum ada CV yang tersimpan, jadi tidak ada yang perlu dihapus.');
  }

  const token = storePendingData({ type: 'do_delete_cv', userId: ctx.from.id });

  ctx.reply('Yakin mau hapus CV yang tersimpan?', {
    reply_markup: {
      inline_keyboard: [
        [{ text: 'Ya, Hapus CV', callback_data: `delcvconf_${token}` }],
        [{ text: 'Batal', callback_data: `cancel_${token}` }]
      ]
    }
  });
});

bot.action(/^delcvconf_(.+)$/, async (ctx) => {
  const token = ctx.match[1];
  const pending = pendingActions.get(token);

  if (!pending || pending.type !== 'do_delete_cv' || pending.userId !== ctx.from.id) {
    return ctx.answerCbQuery('Sesi sudah habis.');
  }

  pendingActions.delete(token);

  const cvPath = path.join(excelHandler.DATA_DIR, `cv_${ctx.from.id}.txt`);
  try {
    if (fs.existsSync(cvPath)) {
      fs.unlinkSync(cvPath);
      await ctx.editMessageText('CV berhasil dihapus. Kirim file PDF baru kapan saja kalau mau simpan CV lagi.');
    } else {
      await ctx.editMessageText('CV tidak ditemukan, mungkin sudah terhapus sebelumnya.');
    }
  } catch (e) {
    await ctx.editMessageText('Terjadi kesalahan saat menghapus CV.');
  }
});

bot.command('coverletter', async (ctx) => {
  const parts = ctx.message.text.split(' ');
  const no = parts[1];

  if (!no || isNaN(Number(no))) {
    return ctx.reply('Format: /coverletter <no_lamaran>\nContoh: /coverletter 3\nKetik /list untuk melihat nomor lamaran.');
  }

  try {
    const existing = await excelHandler.getApplicationByNo(ctx.from.id, no);
    if (!existing) {
      return ctx.reply(`Lamaran No. ${no} tidak ditemukan.`);
    }

    const posisi = existing.values[2];
    const perusahaan = existing.values[3];
    
    let cvText = null;
    const cvPath = path.join(excelHandler.DATA_DIR, `cv_${ctx.from.id}.txt`);
    
    if (fs.existsSync(cvPath)) {
      cvText = fs.readFileSync(cvPath, 'utf8');
      await ctx.reply(`Membaca CV kamu dan merangkai pesan intro untuk posisi ${posisi} di ${perusahaan}...`);
    } else {
      await ctx.reply(`Sedang merangkai pesan intro untuk posisi ${posisi} di ${perusahaan}...\n(Tips: Kirim file PDF CV kamu ke chat ini supaya pesan yang dibuat lebih personal!)`);
    }
    
    let draft;
    let isFallback = false;

    try {
      draft = await geminiHandler.generateCoverLetter(posisi, perusahaan, cvText, GEMINI_API_KEY);
    } catch (geminiErr) {
      console.error('Gemini gagal bikin cover letter, fallback ke template lokal:', geminiErr.message);
      draft = geminiHandler.generateCoverLetterFallback(posisi, perusahaan, cvText);
      isFallback = true;
    }

    const prefix = isFallback
      ? `AI (Gemini) lagi gak bisa diakses, jadi ini draf dari template cadangan (bukan hasil AI) — tolong dibaca ulang & disesuaikan dulu ya sebelum dikirim:\n\n`
      : `Ini draf pesan perkenalannya. Tinggal cek dan kirim!\n\n`;
    const pesanLengkap = `${prefix}${draft}`;

    try {
      await ctx.reply(pesanLengkap, { parse_mode: 'Markdown' });
    } catch (parseErr) {
      console.error('Gagal kirim dengan format Markdown, fallback ke teks biasa:', parseErr.message);
      await ctx.reply(pesanLengkap);
    }
  } catch (err) {
    console.error(err);
    ctx.reply('Gagal membuat cover letter.');
  }
});

bot.command('export', async (ctx) => {
  try {
    const filePath = excelHandler.getFilePath(ctx.from.id);
    if (!fs.existsSync(filePath)) return ctx.reply('Belum ada data buat di-export.');
    await ctx.replyWithDocument({ source: filePath, filename: `applications_${ctx.from.id}.xlsx` });
  } catch (err) {
    console.error(err);
    ctx.reply('Gagal export file.');
  }
});

bot.command('cari', async (ctx) => {
  const keyword = ctx.message.text.split(' ').slice(1).join(' ');
  if (!keyword) {
    return ctx.reply(
      `Ketik posisi pekerjaan apa saja yang mau dicari.\n\n` +
      `Contoh pencarian bebas:\n` +
      `/cari Data Analyst\n` +
      `/cari Copywriter\n` +
      `/cari Flutter Developer`
    );
  }
  try {
    await ctx.reply(`Nyari lowongan "${keyword}"...`);
    const jobs = await jobSearch.searchJobs(keyword, ADZUNA_APP_ID, ADZUNA_APP_KEY);
    if (!jobs.length) return ctx.reply('Gak ketemu lowongan yang cocok.');
    let msg = `Ketemu ${jobs.length} lowongan untuk "${keyword}":\n\n`;
    jobs.forEach((job, i) => {
      msg += `${i + 1}. ${job.posisi}\nPerusahaan: ${job.perusahaan} | Lokasi: ${job.lokasi}\nLink: ${job.link}\n\n`;
    });
    ctx.reply(msg);
  } catch (err) {
    ctx.reply(`Gagal cari lowongan.`);
  }
});

bot.command('stats', async (ctx) => {
  try {
    const rows = await excelHandler.getAllApplications(ctx.from.id);
    if (!rows.length) return ctx.reply('Belum ada data lamaran untuk dianalisis.');

    let total = rows.length;
    let applied = 0, interview = 0, rejected = 0, accepted = 0, ghosting = 0;

    rows.forEach(r => {
      const status = r[7];
      if (status === 'Applied') applied++;
      if (status === 'Interview' || status === 'Test/Assessment') interview++;
      if (status === 'Ditolak') rejected++;
      if (status === 'Diterima') accepted++;
      if (status === 'Ghosting') ghosting++;
    });

    const hitRate = ((interview + accepted) / total * 100).toFixed(1);

    const msg = 
      `Statistik Analisis Lamaran Kamu:\n\n` +
      `Total Apply: ${total} lowongan\n` +
      `Menunggu (Applied): ${applied}\n` +
      `Masuk Tahap Test/Interview: ${interview}\n` +
      `Ditolak: ${rejected}\n` +
      `Diterima: ${accepted}\n` +
      `Di-ghosting: ${ghosting}\n\n` +
      `Conversion Rate: ${hitRate}%\n` +
      `(Persentase lamaran yang berhasil tembus minimal ke tahap interview)`;

    ctx.reply(msg);
  } catch (err) {
    ctx.reply('Gagal menghitung statistik data.');
  }
});

bot.command('backup', async (ctx) => {
  if (!BACKUP_CHAT_ID) return ctx.reply('BACKUP_CHAT_ID belum diisi di .env');
  try {
    await ctx.reply('Ngirim backup semua user sekarang...');
    await sendBackupNow(bot, BACKUP_CHAT_ID);
    await ctx.reply('Backup terkirim!');
  } catch (err) {
    ctx.reply(`Gagal backup: ${err.message}`);
  }
});

bot.command('hapuschat', async (ctx) => {
  awaitingInput.delete(ctx.from.id);
  
  for (const [token, data] of pendingActions.entries()) {
    if (data.userId === ctx.from.id) {
      pendingActions.delete(token);
    }
  }

  ctx.reply(
    `Sesi dan antrean perintah kamu sudah dibersihkan dari memori bot.\n\n` +
    `Untuk menghapus riwayat pesan chat di layar ini, kamu bisa menggunakan fitur "Clear History" atau "Bersihkan Riwayat" bawaan dari aplikasi Telegram ya.`
  );
});

bot.on('text', async (ctx, next) => {
  const state = awaitingInput.get(ctx.from.id);
  
  if (state && !ctx.message.text.startsWith('/')) {
    const newValue = ctx.message.text;
    
    if (newValue.toLowerCase() === 'batal') {
      awaitingInput.delete(ctx.from.id);
      return ctx.reply('Proses update kolom dibatalkan.');
    }
    
    const updated = await excelHandler.updateField(ctx.from.id, state.no, state.field, newValue);
    awaitingInput.delete(ctx.from.id);
    
    if (updated) {
      return ctx.reply(`Kolom ${state.field} untuk lamaran No. ${state.no} berhasil diupdate menjadi:\n${newValue}`);
    } else {
      return ctx.reply(`Gagal update, data tidak ditemukan.`);
    }
  }
  return next();
});

setupDailyBackup(bot, BACKUP_CHAT_ID);
setupReminders(bot);

bot.launch();
console.log('Bot jalan! Mode Multi-user, Interactive UX, Full Editing & CV Parser aktif.');

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));

// Dummy Web Server khusus untuk Render Web Services
const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.send('Bot jalan kok santai aja bos!');
});

app.listen(PORT, () => {
  console.log(`Dummy server jalan di port ${PORT}`);
});