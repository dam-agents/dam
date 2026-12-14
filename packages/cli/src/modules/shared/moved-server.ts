/**
 * UNIT_BOUNDARY_DESCRIPTION: what a request that the server answers with a
 * redirect to another origin means for a user: the install moved, so the saved
 * credential is not for the new one, and the CLI names the sign-in there
 * instead of replaying the request. Only an http(s) origin counts as a move,
 * a same-origin redirect is not one, and the address stays display text: it is
 * the server's to choose, so it never becomes part of a command.
 */
export function movedServerReason(
  host: string,
  location: string | null,
): string | null {
  const target = movedOrigin(host, location);
  return target === null ? null : `${host} moved to ${target}/`;
}

function movedOrigin(host: string, location: string | null): string | null {
  if (location === null) return null;
  let target: URL;
  try {
    target = new URL(location, host);
  } catch {
    return null;
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") return null;
  return target.origin === new URL(host).origin ? null : target.origin;
}
