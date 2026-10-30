// Anchored and applied to short tokens only (see extractEmails), so a huge file with no "@"
// cannot make the regex run slowly.
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const SEPARATORS = /[\s,;:=|"'<>()[\]{}]+/;
const MAX_EMAIL_LENGTH = 254;

/**
 * Pull every email address out of a CSV or plain-text file. Works with any column layout
 * or one-address-per-line files. Duplicates are removed (case-insensitive).
 */
export function extractEmails(text: string): string[] {
  const found = text.split(SEPARATORS).filter((t) => t.length <= MAX_EMAIL_LENGTH && EMAIL_RE.test(t));
  return [...new Set(found.map((e) => e.toLowerCase()))];
}
