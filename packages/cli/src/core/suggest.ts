/** "Did you mean": the closest of some words to one that was typed (Damerau-Levenshtein, so a swapped pair of letters is one mistake). */

export function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[a.length]![b.length]!;
}

/** The candidates close to `word`, nearest first: a start of one, or a few letters off (fewer allowed for a short word). */
export function closest(word: string, candidates: readonly string[], limit = 3): string[] {
  const w = word.toLowerCase();
  if (!w) return [];
  const allowed = w.length <= 3 ? 1 : w.length <= 6 ? 2 : 3;
  return [...new Set(candidates)]
    .map((c) => ({ c, d: c.toLowerCase().startsWith(w) ? 0 : distance(w, c.toLowerCase()) }))
    .filter((x) => x.d <= allowed)
    .sort((x, y) => x.d - y.d || x.c.length - y.c.length)
    .slice(0, limit)
    .map((x) => x.c);
}
