const STATUS_LIST = [
  'Applied', 'Interview', 'Test/Assessment', 'Offering', 'Diterima', 'Ditolak', 'Ghosting'
];

function levenshtein(a, b) {
  a = a.toLowerCase();
  b = b.toLowerCase();
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[m][n];
}

function matchStatus(rest) {
  const restTrimmed = rest.trim();
  const words = restTrimmed.split(/\s+/);
  const firstWord = words[0];
  const catatan = words.slice(1).join(' ');

  const exact = STATUS_LIST.find((s) => s.toLowerCase() === firstWord.toLowerCase());
  if (exact) {
    return { type: 'exact', status: exact, catatan };
  }

  let best = null;
  for (const s of STATUS_LIST) {
    const d = levenshtein(firstWord, s);
    if (!best || d < best.distance) {
      best = { status: s, distance: d };
    }
  }

  const threshold = Math.max(1, Math.floor(best.status.length * 0.35));

  if (best.distance > 0 && best.distance <= threshold) {
    return {
      type: 'fuzzy',
      suggestion: best.status,
      original: firstWord,
      catatan
    };
  }

  return {
    type: 'unknown',
    original: firstWord,
    catatan
  };
}

module.exports = { STATUS_LIST, matchStatus, levenshtein };