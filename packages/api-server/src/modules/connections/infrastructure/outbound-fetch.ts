import { Agent, type Dispatcher, fetch as undiciFetch } from "undici";

import {
  RefusedTarget,
  connectLookup,
  refusedTargetReason,
} from "./refused-target.js";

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

/* UNIT_BOUNDARY_DESCRIPTION: the refusal a failed connection carries. The
 * transport reports a refused connect as a failed fetch, so this walks back to
 * the address policy's reason, which is what the person reads. */
function refusalOf(err: unknown): Error | null {
  let seen: unknown = err;
  for (let depth = 0; depth < 3 && seen instanceof Error; depth += 1) {
    if (seen instanceof RefusedTarget) return seen;
    seen = (seen as { cause?: unknown }).cause;
  }
  return null;
}

export type SetupFetch = (
  target: URL,
  init: RequestInit & { dispatcher?: Dispatcher },
) => Promise<Response>;

const connectWithPolicy: SetupFetch = async (target, init) =>
  (await undiciFetch(
    target,
    init as Parameters<typeof undiciFetch>[1],
  )) as unknown as Response;

let transport: SetupFetch = connectWithPolicy;
let setupAgent: Agent | null = null;

/* UNIT_BOUNDARY_DESCRIPTION: the transport the guarded fetch sends with, so a
 * spec answers the request without a socket and the connection step keeps its
 * one seam. The default is undici's fetch, whose connect step is the one the
 * policy can reach. */
export function configureOutboundTransport(next?: SetupFetch): void {
  transport = next ?? connectWithPolicy;
  void setupAgent?.destroy();
  setupAgent = null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the fetch that integration setup uses for the
 * addresses a person and a provider name. A refused target is answered with an
 * error before the connection opens, the connection itself is refused when the
 * address it would open to is refused, and a redirect is answered with an error
 * instead of a second request, so neither the endpoint nor anything it names
 * receives the api-server's request. The caller's signal covers the address
 * check as well as the request.
 */
export const outboundFetch: OutboundFetch = async (url, init) => {
  const target = new URL(String(url));
  const refused =
    credentialReason(target) ??
    (await refusedTargetReason(target.hostname, init?.signal ?? undefined));
  if (refused !== null) throw new RefusedTarget(refused);
  setupAgent ??= new Agent({ connect: { lookup: connectLookup } });
  let res: Response;
  try {
    res = await transport(target, {
      ...init,
      redirect: "manual",
      dispatcher: setupAgent,
    });
  } catch (err) {
    throw refusalOf(err) ?? err;
  }
  if (res.status >= 300 && res.status < 400)
    throw new RefusedTarget(
      res.headers.get("location") === null
        ? `${target.origin} answered HTTP ${res.status}, which setup does not read past`
        : `${target.origin} answered with a redirect`,
    );
  return res;
};
