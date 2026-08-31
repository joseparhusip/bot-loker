const axios = require('axios');

async function searchJobs(keyword, appId, appKey, country = 'sg') {
  const url = `https://api.adzuna.com/v1/api/jobs/${country}/search/1`;

  try {
    const res = await axios.get(url, {
      params: {
        app_id: appId,
        app_key: appKey,
        results_per_page: 5,
        what: keyword
      },
      timeout: 10000
    });

    return res.data.results.map((job) => ({
      posisi: job.title,
      perusahaan: job.company?.display_name || '-',
      lokasi: job.location?.display_name || '-',
      link: job.redirect_url,
      gaji: job.salary_min
        ? `${Math.round(job.salary_min)} - ${Math.round(job.salary_max || job.salary_min)}`
        : '-'
    }));
  } catch (err) {
    if (err.response) {
      const contentType = err.response.headers?.['content-type'] || '';
      if (contentType.includes('text/html')) {
        throw new Error(
          `Adzuna sedang bermasalah di sisi server mereka (status ${err.response.status}). Coba lagi beberapa saat lagi.`
        );
      }
      throw new Error(
        `Adzuna menolak request (status ${err.response.status}): ${JSON.stringify(err.response.data)}`
      );
    }
    if (err.code === 'ECONNABORTED') {
      throw new Error('Request ke Adzuna timeout, coba lagi.');
    }
    throw err;
  }
}

module.exports = { searchJobs };