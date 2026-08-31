const fs = require('fs');
const path = require('path');
const cron = require('node-cron');
const { DATA_DIR } = require('./excelHandler');

async function sendBackupNow(bot, backupChatId) {
  if (!fs.existsSync(DATA_DIR)) {
    throw new Error('Folder data belum ada.');
  }

  const files = fs.readdirSync(DATA_DIR).filter(file => file.endsWith('.xlsx'));
  
  if (files.length === 0) {
    throw new Error('Belum ada file Excel untuk dibackup.');
  }

  const tanggal = new Date().toLocaleString('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short'
  });

  await bot.telegram.sendMessage(backupChatId, `📦 Memulai proses auto-backup harian — ${tanggal}\nJumlah file: ${files.length}`);

  for (const file of files) {
    const filePath = path.join(DATA_DIR, file);
    try {
      await bot.telegram.sendDocument(
        backupChatId,
        { source: filePath, filename: file },
        { caption: `Backup: ${file}` }
      );
    } catch (e) {
      console.error(`Gagal mengirim file ${file}:`, e.message);
    }
  }
}

function setupDailyBackup(bot, backupChatId, cronExpr = '0 7 * * *') {
  if (!backupChatId) {
    console.log('ℹ️  BACKUP_CHAT_ID belum diisi, auto-backup harian dimatikan.');
    return;
  }

  cron.schedule(
    cronExpr,
    async () => {
      try {
        await sendBackupNow(bot, backupChatId);
        console.log('✅ Backup harian semua file berhasil dikirim.');
      } catch (err) {
        console.error('❌ Backup harian gagal:', err.message);
        try {
          await bot.telegram.sendMessage(backupChatId, `⚠️ Auto-backup hari ini gagal: ${err.message}`);
        } catch (_) {}
      }
    },
    { timezone: 'Asia/Jakarta' }
  );

  console.log(`✅ Auto-backup harian multi-user aktif (jadwal cron: "${cronExpr}", Asia/Jakarta).`);
}

module.exports = { sendBackupNow, setupDailyBackup };