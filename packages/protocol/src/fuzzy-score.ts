/**
 * Scores how well a query matches a name: every query letter must appear in order.
 * A match at the start and consecutive letters score higher. Null means no match.
 */
export function fuzzyScore(query: string, name: string): number | null {
  if (!query) return 0;
  const q = query.toLowerCase();
  const n = name.toLowerCase();
  if (n.startsWith(q)) return 1000 - n.length;
  if (n.includes(q)) return 500 - n.indexOf(q) - n.length;
  let score = 0;
  let position = -1;
  for (const char of q) {
    const next = n.indexOf(char, position + 1);
    if (next === -1) return null;
    score += next === position + 1 ? 5 : 1;
    position = next;
  }
  return score - n.length;
}
