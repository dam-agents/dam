const LOGIN = "dam auth login";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a request that the server answers with a
 * redirect to another origin means for a user: the install moved, so the saved
 * credential is not for the new one, and the CLI names the login that signs in
 * there instead of replaying the request. A same-origin redirect is not a move.
 */
export function movedServerReason(
  host: string,
  location: string | null,
): string | null {
  if (location === null) return null;
  let origin: string;
  try {
    origin = new URL(location, host).origin;
  } catch {
    return null;
  }
  if (origin === new URL(host).origin) return null;
  return `${host} moved to ${origin}/; run \`${LOGIN} ${origin}\``;
}
