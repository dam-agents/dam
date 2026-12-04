import { refusedTargetReason } from "./refused-target.js";

export type OutboundFetch = (
  url: string | URL,
  init?: RequestInit,
) => Promise<Response>;

/* UNIT_BOUNDARY_DESCRIPTION: the refusal for an address that carries a
 * credential of its own, which the platform never sends: the runtime reports
 * such an address back with the credential in it, and that text reaches the
 * person. */
function credentialReason(target: URL): string | null {
  return target.username !== "" || target.password !== ""
    ? "the address carries a credential, which the platform does not send"
    : null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the fetch that integration setup uses for the
 * addresses a person and a provider name. A refused target is answered with an
 * error before the connection opens, and a redirect is answered with an error
 * instead of a second request, so neither the endpoint nor anything it names
 * receives the api-server's request. The caller's signal covers the address
 * check as well as the request.
 */
export const outboundFetch: OutboundFetch = async (url, init) => {
  const target = new URL(String(url));
  const refused =
    credentialReason(target) ??
    (await refusedTargetReason(target.hostname, init?.signal ?? undefined));
  if (refused !== null) throw new Error(refused);
  const res = await fetch(target, { ...init, redirect: "manual" });
  if (res.status >= 300 && res.status < 400)
    throw new Error(`${target.origin} answered with a redirect`);
  return res;
};
