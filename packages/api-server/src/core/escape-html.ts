const CACHE_SIZED_PIECE = 16 * 1024;

function escapePiece(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/* UNIT_BOUNDARY_DESCRIPTION: escapes the five characters HTML gives a meaning to. Each replacement copies the whole string, and on a page of many megabytes these copies grow to tens of megabytes: escaping a 10 MiB page full of `"` and `&` took seconds. So a long string is escaped in pieces of 16 KiB, which stay in the processor's cache, and the pieces are joined again. Every escaped character is one UTF-16 unit, so a piece's edge, even one inside a surrogate pair, changes nothing in the result. */
export function escapeHtml(s: string): string {
  if (s.length <= CACHE_SIZED_PIECE) return escapePiece(s);
  const pieces: string[] = [];
  for (let at = 0; at < s.length; at += CACHE_SIZED_PIECE)
    pieces.push(escapePiece(s.slice(at, at + CACHE_SIZED_PIECE)));
  return pieces.join("");
}
