const cron = require('node-cron');
const fs = require('fs');
const { DATA_DIR, getAllApplications } = require('./excelHandler');

function setupReminders(bot) {
  cron.schedule('0 9 * * *', async () => {
    if (!fs.existsSync(DATA_DIR)) return;

    const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.xlsx'));
    const today = new Date();

    for (const file of files) {
      const userId = file.split('_')[1].replace('.xlsx', '');
      
      try {
        const rows = await getAllApplications(userId);
        let reminderMsg = `Peringatan Follow-up Lamaran!\n\n`;
        let hasReminder = false;

        rows.forEach(r => {
          const no = r[0];
          const tanggalApplyStr = r[1];
          const posisi = r[3];
          const perusahaan = r[4];
          const status = r[7];

          if (status === 'Applied' || status === 'Interview') {
            const parts = String(tanggalApplyStr || '').split('/');
            const tgl = parseInt(parts[0], 10);
            const bln = parseInt(parts[1], 10);
            const thn = parseInt(parts[2], 10);

            const isValid = parts.length === 3 && !isNaN(tgl) && !isNaN(bln) && !isNaN(thn)
              && bln >= 1 && bln <= 12 && tgl >= 1 && tgl <= 31;

            if (!isValid) {
              console.error(`Format tanggal tidak valid untuk No. ${no} (user ${userId}): "${tanggalApplyStr}"`);
              return;
            }

            // Pakai konstruktor Date numerik (bukan string parsing) biar hasilnya
            // konsisten di semua environment/timezone.
            const applyDate = new Date(thn, bln - 1, tgl);
            const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
            const diffDays = Math.floor((todayMidnight - applyDate) / (1000 * 60 * 60 * 24));

            if (diffDays >= 7) {
              reminderMsg += `No. ${no} - ${posisi} @ ${perusahaan}\nSudah ${diffDays} hari sejak apply/interview. Waktunya follow-up HR atau update status!\n\n`;
              hasReminder = true;
            }
          }
        });

        if (hasReminder) {
          await bot.telegram.sendMessage(userId, reminderMsg);
        }
      } catch (err) {
        console.error(`Gagal memproses reminder untuk user ${userId}:`, err.message);
      }
    }
  }, { timezone: 'Asia/Jakarta' });
}

module.exports = { setupReminders };