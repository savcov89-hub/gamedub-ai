/**
 * Fuzzy text similarity for deduplicating consecutive OCR subtitle reads.
 * Combines Sørensen–Dice bigram similarity and normalized Levenshtein similarity.
 */

export function normalizeSubtitle(input: string): string {
  return input
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function diceSimilarity(a: string, b: string): number {
  const s1 = normalizeSubtitle(a).replace(/\s/g, '');
  const s2 = normalizeSubtitle(b).replace(/\s/g, '');
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) {
    return s1 === s2 ? 1 : 0;
  }

  const bigrams = new Map<string, number>();
  for (let i = 0; i < s1.length - 1; i++) {
    const bg = s1.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
  }

  let matches = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bg = s2.slice(i, i + 2);
    const count = bigrams.get(bg) || 0;
    if (count > 0) {
      bigrams.set(bg, count - 1);
      matches++;
    }
  }

  const denom = (s1.length - 1) + (s2.length - 1);
  return denom > 0 ? (2 * matches) / denom : 0;
}

export function levenshteinSimilarity(a: string, b: string): number {
  const s1 = normalizeSubtitle(a);
  const s2 = normalizeSubtitle(b);
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;

  const m = s1.length;
  const n = s2.length;
  const maxLen = Math.max(m, n);
  if (maxLen === 0) return 1;

  // Quick bound check
  if (Math.abs(m - n) / maxLen > 0.5) {
    return 1 - Math.abs(m - n) / maxLen;
  }

  let prev = new Uint16Array(n + 1);
  let curr = new Uint16Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const c1 = s1.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = c1 === s2.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return 1 - prev[n] / maxLen;
}

export function subtitleSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  return Math.max(diceSimilarity(a, b), levenshteinSimilarity(a, b));
}

export function isDuplicateSubtitle(nextText: string, prevText: string, threshold = 0.8): boolean {
  if (!prevText) return false;
  return subtitleSimilarity(nextText, prevText) >= threshold;
}
