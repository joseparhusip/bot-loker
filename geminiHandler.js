const { GoogleGenAI } = require('@google/genai');

const PROMPT_EXTRACT = `
Kamu akan menerima screenshot halaman lowongan kerja (dari Glints, LinkedIn, Jobstreet, Upwork, dll).
Ekstrak informasi berikut dari gambar, dan balas HANYA dalam format JSON murni (tanpa markdown, tanpa penjelasan):

{
  "platform": "nama platform (Glints/LinkedIn/Jobstreet/Upwork/dll, tebak dari tampilan/logo)",
  "posisi": "nama posisi/jabatan yang dilamar",
  "perusahaan": "nama perusahaan",
  "lokasi": "lokasi kerja atau Remote jika tidak ada tulis '-'",
  "link": "link loker jika terlihat di gambar, kalau tidak ada tulis '-'"
}

Jika salah satu field tidak ditemukan di gambar, isi dengan "-".
`;

async function extractJobInfoFromImage(base64Image, apiKey) {
  const ai = new GoogleGenAI({ apiKey });

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: [
      {
        role: 'user',
        parts: [
          { text: PROMPT_EXTRACT },
          {
            inlineData: {
              mimeType: 'image/jpeg',
              data: base64Image
            }
          }
        ]
      }
    ]
  });

  const rawText = response.text;
  const cleaned = rawText.replace(/```json|```/g, '').trim();

  try {
    return JSON.parse(cleaned);
  } catch (e) {
    throw new Error('Gagal parse hasil Gemini: ' + rawText);
  }
}

function buildSalutation(perusahaan) {
  const namaPerusahaan = (perusahaan && perusahaan !== '-') ? perusahaan : 'Perusahaan';
  return `Kepada HR ${namaPerusahaan},`;
}

async function generateCoverLetter(posisi, perusahaan, cvText, apiKey) {
  const ai = new GoogleGenAI({ apiKey });

  let prompt = `Buatkan ISI pesan perkenalan (cover letter) yang profesional namun tidak kaku untuk melamar posisi ${posisi} di ${perusahaan}.\n\n`;

  if (cvText) {
    prompt += `Berikut adalah teks dari CV pelamar:\n${cvText.substring(0, 3500)}\n\n`;
    prompt += `ATURAN ISI:\n`;
    prompt += `1. JANGAN gunakan placeholder atau kurung siku seperti [Nama], [Kampus], atau [Skill].\n`;
    prompt += `2. TULIS LANGSUNG nama asli pelamar, jurusan, nama kampus, pengalaman, dan skill yang ada di dalam teks CV tersebut. Rangkai dengan kalimat yang natural dan nyambung dengan posisi ${posisi}.\n`;
    prompt += `3. Jika ada portofolio atau link di CV, cantumkan.\n\n`;
  } else {
    prompt += `Kosongkan bagian nama, link portofolio, dan pengalaman spesifik dengan kurung siku seperti [Nama Kamu] atau [Skill yang dikuasai] agar mudah disesuaikan.\n\n`;
  }

  prompt += `ATURAN BAHASA (WAJIB DIIKUTI KETAT):\n`;
  prompt += `1. Gunakan ejaan dan tata bahasa Indonesia baku sesuai PUEBI (Pedoman Umum Ejaan Bahasa Indonesia): penggunaan huruf kapital pada awal kalimat, nama diri, nama lembaga/perusahaan, dan gelar; penggunaan tanda baca (koma, titik) sesuai kaidah kalimat majemuk dan kalimat efektif.\n`;
  prompt += `2. Hindari kalimat rancu, berlebihan (hiperbolis), atau tidak efektif. Gunakan kalimat yang lugas, sopan, dan profesional.\n`;
  prompt += `3. Setiap kata atau istilah berbahasa asing (bahasa Inggris) dan istilah teknis (contoh: React Native, Flutter, backend, database, pipeline, dashboard, framework) HARUS dicetak miring dengan mengapit kata/frasa tersebut dengan tanda garis bawah tunggal, contoh: _React Native_, _backend_, _pipeline_. Nama produk/aplikasi yang sudah baku seperti Excel atau nama perusahaan TIDAK perlu dimiringkan.\n`;
  prompt += `4. JANGAN gunakan tanda bintang (*) sama sekali, dan jangan gunakan format tebal.\n`;
  prompt += `5. JANGAN menuliskan baris salam pembuka (seperti "Kepada Tim..." atau "Kepada HR...") maupun kata sapaan pembuka apa pun — langsung mulai dari paragraf pertama isi surat (contoh awal: "Dengan hormat, saya ..." atau langsung memperkenalkan diri).\n`;
  prompt += `6. Akhiri dengan penutup baku seperti "Hormat saya," diikuti nama lengkap pelamar di baris berikutnya (ambil nama asli dari CV jika tersedia, atau tulis [Nama Kamu] jika CV tidak tersedia).`;

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }]
      }
    ]
  });

  const isiSurat = response.text.trim();
  return `${buildSalutation(perusahaan)}\n\n${isiSurat}`;
}

module.exports = { extractJobInfoFromImage, generateCoverLetter };