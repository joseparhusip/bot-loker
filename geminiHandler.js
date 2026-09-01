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
    model: 'gemini-3.1-flash-lite',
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
    model: 'gemini-3.1-flash-lite',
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

// Daftar istilah teknis/asing umum yang perlu dimiringkan (aturan bahasa yang sama
// kayak yang dipakai prompt Gemini), dipakai buat nyari skill dari teks CV secara kasar
// tanpa AI.
const KNOWN_SKILL_TERMS = [
  'React', 'React Native', 'Vue', 'Angular', 'Node.js', 'Express', 'Next.js',
  'Flutter', 'Kotlin', 'Swift', 'Django', 'Laravel', 'Spring Boot', 'Golang',
  'Python', 'Java', 'JavaScript', 'TypeScript', 'PHP', 'Ruby', 'C++', 'C#',
  'SQL', 'MySQL', 'PostgreSQL', 'MongoDB', 'Redis', 'Docker', 'Kubernetes',
  'AWS', 'GCP', 'Azure', 'Git', 'CI/CD', 'REST API', 'GraphQL', 'Figma',
  'Photoshop', 'Excel', 'Power BI', 'Tableau', 'Machine Learning', 'backend',
  'frontend', 'fullstack', 'database', 'pipeline', 'dashboard', 'framework'
];

// Coba tebak nama pelamar dari teks CV secara kasar: biasanya nama ada di baris
// pertama yang bukan header umum kayak "curriculum vitae", email, atau nomor telepon.
function guessNameFromCvText(cvText) {
  if (!cvText) return null;
  const lines = cvText.split('\n').map((l) => l.trim()).filter(Boolean);
  const skipPattern = /curriculum vitae|resume|@|http|www\.|^\+?\d[\d\s-]{6,}$/i;

  for (const line of lines.slice(0, 8)) {
    if (skipPattern.test(line)) continue;
    const wordCount = line.split(/\s+/).length;
    // Nama biasanya pendek (2-5 kata) dan gak diakhiri titik/koma kayak kalimat biasa.
    if (wordCount >= 2 && wordCount <= 5 && line.length <= 60 && !/[.,:;]$/.test(line)) {
      return line;
    }
  }
  return null;
}

// Cari skill yang eksplisit disebut di teks CV, biar draf fallback masih nyambung
// dikit ke pelamarnya (bukan template kosong generik banget).
function guessSkillsFromCvText(cvText) {
  if (!cvText) return [];
  const found = [];
  for (const term of KNOWN_SKILL_TERMS) {
    const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    if (re.test(cvText)) found.push(term);
    if (found.length >= 5) break;
  }
  return found;
}

function italicizeTerm(term) {
  // Ikutin aturan bahasa yang sama: istilah asing/teknis diapit garis bawah tunggal.
  // "Excel" sengaja dikecualikan karena udah dianggap baku.
  if (term.toLowerCase() === 'excel') return term;
  return `_${term}_`;
}

// Fallback lokal murni (tanpa panggil AI sama sekali) buat generate cover letter,
// dipakai kalau Gemini lagi down/limit/dihentikan. Hasilnya template statis yang
// disesuaikan seadanya pakai info dari CV (kalau ada), BUKAN pengganti kualitas
// tulisan AI — makanya user selalu diingetin buat cek & edit manual sebelum kirim.
function generateCoverLetterFallback(posisi, perusahaan, cvText) {
  const namaPerusahaan = (perusahaan && perusahaan !== '-') ? perusahaan : 'perusahaan Bapak/Ibu';
  const namaPelamar = guessNameFromCvText(cvText);
  const skills = guessSkillsFromCvText(cvText);

  let body = `Dengan hormat, saya bermaksud melamar posisi ${posisi} di ${namaPerusahaan}.\n\n`;

  if (skills.length > 0) {
    const skillsText = skills.map(italicizeTerm).join(', ');
    body += `Saya memiliki pengalaman dan ketertarikan pada ${skillsText}, dan yakin hal tersebut dapat menjadi kontribusi yang baik untuk posisi ini. `;
  }

  body += `Saya sangat antusias untuk dapat bergabung dan berkontribusi di ${namaPerusahaan}, serta terbuka untuk mendiskusikan lebih lanjut mengenai kualifikasi saya melalui wawancara.\n\n`;
  body += `Atas perhatian dan waktu yang diberikan, saya ucapkan terima kasih.\n\n`;
  body += `Hormat saya,\n${namaPelamar || '[Nama Kamu]'}`;

  return `${buildSalutation(perusahaan)}\n\n${body}`;
}

function isQuotaExceededError(err) {
  const msg = String(err?.message || '');
  return msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429') || msg.toLowerCase().includes('quota exceeded');
}

function extractRetryDelaySeconds(err) {
  const msg = String(err?.message || '');
  // Cocok buat format "retryDelay":"42s" maupun teks "Please retry in 42.96s"
  const match = msg.match(/retry(?:Delay)?"?\s*(?:in\s*)?[:\s]*"?(\d+(?:\.\d+)?)s/i);
  return match ? Math.ceil(parseFloat(match[1])) : null;
}

module.exports = {
  extractJobInfoFromImage,
  generateCoverLetter,
  generateCoverLetterFallback,
  isQuotaExceededError,
  extractRetryDelaySeconds
};