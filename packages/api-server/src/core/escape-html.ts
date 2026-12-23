/* A long string is escaped in pieces of this many characters. Each of the
 * five replacements copies the whole string, and on a page of many megabytes
 * those copies grow to tens of megabytes each: escaping a 10 MiB page full of
 * `"` and `&` took seconds. A piece this size stays in the processor's cache,
 * so the same work takes a fraction of that time. */
const PIECE = 16 * 1024;

function escapePiece(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function escapeHtml(s: string): string {
  if (s.length <= PIECE) return escapePiece(s);
  const pieces: string[] = [];
  for (let at = 0; at < s.length; at += PIECE)
    pieces.push(escapePiece(s.slice(at, at + PIECE)));
  return pieces.join("");
}
