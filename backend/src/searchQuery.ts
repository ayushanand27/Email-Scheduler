/**
 * searchQuery.ts - turns what a user typed into a safe MySQL FULLTEXT "boolean mode" query.
 *
 * Boolean mode gives operators like + - * " ( ) @ < > ~ special meaning. We never pass user text through:
 * we keep only letters, digits and a few email characters, split into words, and build every term ourselves
 * as a required prefix match (+word*). So user input can not change the meaning of the query.
 * Words shorter than 3 characters are not indexed by InnoDB, so they are left out here (the LIKE fallback covers them).
 */
// InnoDB ignores these words (its default stopword list, 3+ letters). If one were a required term, nothing could match.
const STOPWORDS = new Set([
  "about", "are", "com", "for", "from", "how", "that", "the", "this", "was", "what", "when", "where", "who", "will", "with", "und", "www",
]);

export function toBooleanQuery(input: string): string | null {
  const words = input
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u) // anything that is not a letter or digit separates words
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    .slice(0, 8); // cap the number of terms
  if (words.length === 0) return null;
  return words.map((w) => `+${w}*`).join(" ");
}
