import { lookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

const LINK_LOCAL = new BlockList();
LINK_LOCAL.addSubnet("169.254.0.0", 16, "ipv4");
LINK_LOCAL.addSubnet("fe80::", 10, "ipv6");

const NO_HOST = new BlockList();
NO_HOST.addSubnet("0.0.0.0", 8, "ipv4");
NO_HOST.addAddress("::", "ipv6");

const CLOUD_METADATA = new BlockList();
CLOUD_METADATA.addAddress("169.254.169.254", "ipv4");
CLOUD_METADATA.addAddress("100.100.100.200", "ipv4");
CLOUD_METADATA.addAddress("fd00:ec2::254", "ipv6");

const NAT64 = new BlockList();
NAT64.addSubnet("64:ff9b::", 96, "ipv6");

const PRIVATE = new BlockList();
PRIVATE.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE.addSubnet("192.168.0.0", 16, "ipv4");
PRIVATE.addSubnet("100.64.0.0", 10, "ipv4");
PRIVATE.addSubnet("fc00::", 7, "ipv6");

const TIMED_OUT = Symbol("timed out");

let allowPrivateTargets = false;

export interface OutboundAddress {
  readonly address: string;
  readonly family: number;
}

export type OutboundResolver = (
  host: string,
  lookup?: { family?: number; hints?: number },
) => Promise<readonly OutboundAddress[] | null>;

const dnsResolver: OutboundResolver = (host, opts) =>
  lookup(host, {
    all: true,
    ...(opts?.family ? { family: opts.family } : {}),
    ...(opts?.hints !== undefined ? { hints: opts.hints } : {}),
  });

let resolveHost: OutboundResolver = dnsResolver;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the install's switch for the addresses inside its
 * own network. Off by default, so Connection setup reaches only an address the
 * internet can route to, whatever the api-server itself can reach. The chart
 * value `connections.outbound.allowPrivateTargets` turns it on for an install
 * that runs the service the Connection names. The resolver is the one read both
 * before the connection and when it opens, so both reads answer the same policy.
 */
export function configureOutboundTargets(opts: {
  allowPrivateTargets: boolean;
  resolveHost?: OutboundResolver;
}): void {
  allowPrivateTargets = opts.allowPrivateTargets;
  resolveHost = opts.resolveHost ?? dnsResolver;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the addresses a name answers with, as the address
 * policy reads them. A resolver that fails answers with nothing, which the
 * check before a connection leaves to the connection itself.
 */
export async function resolveOutboundAddresses(
  host: string,
  lookup?: { family?: number; hints?: number },
): Promise<readonly OutboundAddress[] | null> {
  try {
    return await resolveHost(host, lookup);
  } catch {
    return null;
  }
}

/** UNIT_BOUNDARY_DESCRIPTION: the reason the policy refuses one address, or null when it may be used. */
export function addressRefusalReason(address: string): string | null {
  const family = isIP(address);
  if (family === 0) return null;
  return addressReason(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the one refusal the platform states for a target it
 * does not send a request to, or does not read past: an address the policy
 * refuses, an address that carries a credential of its own, and an answer that
 * would move the request to another address or ends it with no address to go to.
 * A caller tells it from a network failure and reports the platform's reason.
 */
export class RefusedTarget extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "RefusedTarget";
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the name lookup of the connection itself, so the
 * address a socket opens to is judged by the policy, whatever the name answered
 * for the check before it. It answers with the checked addresses, so the
 * connection reaches nothing the policy did not see.
 */
export const connectLookup: LookupFunction = ((
  hostname: string,
  options: { all?: boolean; family?: number; hints?: number },
  callback: (...answers: unknown[]) => void,
) => {
  const family =
    options.family === 4 || options.family === 6 ? options.family : 0;
  void resolveHost(hostname, {
    ...(options.family ? { family: options.family } : {}),
    ...(options.hints !== undefined ? { hints: options.hints } : {}),
  }).then(
    (answers) => {
      const usable = (answers ?? []).filter(
        (a) => family === 0 || a.family === family,
      );
      const refused = usable
        .map((a) => addressRefusalReason(a.address))
        .find((reason) => reason !== null);
      if (refused !== undefined) {
        callback(new RefusedTarget(refused), "", 0);
        return;
      }
      const [first] = usable;
      if (!first) {
        callback(
          Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
            code: "ENOTFOUND",
          }),
          "",
          0,
        );
        return;
      }
      if (options.all) callback(null, usable);
      else callback(null, first.address, first.family);
    },
    (err: Error) => callback(err, "", 0),
  );
}) as unknown as LookupFunction;

/* UNIT_BOUNDARY_DESCRIPTION: a name that only a cluster resolves: a Service
 * name under `.svc`, and a single label, which a pod's own search path answers
 * from the cluster. */
function isClusterName(host: string): boolean {
  return (
    host.endsWith(".svc") ||
    host.endsWith(".svc.cluster.local") ||
    !host.includes(".")
  );
}

function nat64EmbeddedIpv4(address: string): string {
  const lastColon = address.lastIndexOf(":");
  const tail = lastColon >= 0 ? address.slice(lastColon + 1) : "";
  if (tail.includes(".")) return tail;
  const [leftRaw, rightRaw] = address.split("::");
  const left = leftRaw ? leftRaw.split(":") : [];
  const right =
    rightRaw !== undefined ? (rightRaw ? rightRaw.split(":") : []) : [];
  const groups =
    rightRaw !== undefined
      ? [
          ...left,
          ...Array<string>(8 - left.length - right.length).fill("0"),
          ...right,
        ]
      : left;
  const hi = parseInt(groups[6]!, 16);
  const lo = parseInt(groups[7]!, 16);
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

function addressReason(
  address: string,
  family: "ipv4" | "ipv6",
): string | null {
  if (family === "ipv6" && NAT64.check(address, "ipv6"))
    return addressReason(nat64EmbeddedIpv4(address), "ipv4");
  if (LOOPBACK.check(address, family))
    return "the address is a loopback address, and the platform does not connect to one";
  if (LINK_LOCAL.check(address, family))
    return "the address is a link-local address, and the platform does not connect to one";
  if (NO_HOST.check(address, family))
    return "the address names no host, and the platform does not connect to one";
  if (CLOUD_METADATA.check(address, family))
    return "the address is a cloud metadata address, and the platform does not connect to one";
  if (!allowPrivateTargets && PRIVATE.check(address, family))
    return "the address is inside a private network, which Connection setup does not reach on this install";
  return null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the reason the api-server does not open a
 * connection to `host`, or null when it may. Integration setup fetches what a
 * person and a provider name, so a loopback, link-local or private address
 * would make the api-server reach a service of its own host or of its network,
 * and the install's switch decides the private half. A name is resolved here,
 * and once more at the socket through `connectLookup`: a name that does not
 * resolve here is left to the connection, an answer that changes between the
 * two reads is judged again at the socket, and a name that does not answer
 * before `deadline` is refused.
 */
export async function refusedTargetReason(
  host: string,
  deadline?: AbortSignal,
): Promise<string | null> {
  const bare = host.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const family = isIP(bare);
  if (family !== 0) return addressReason(bare, family === 4 ? "ipv4" : "ipv6");
  if (bare === "localhost" || bare.endsWith(".localhost"))
    return "the address is a loopback address, and the platform does not connect to one";
  if (!allowPrivateTargets && isClusterName(bare))
    return "the name is a cluster Service name, which Connection setup does not reach on this install";
  const looked = await Promise.race([
    resolveOutboundAddresses(bare),
    deadline ? aborted(deadline) : new Promise<never>(() => {}),
  ]);
  if (looked === TIMED_OUT)
    return "the name did not answer in time, and the platform does not connect to a name it could not read";
  if (looked === null) return null;
  for (const { address } of looked) {
    const seen = isIP(address);
    if (seen === 0) continue;
    const reason = addressReason(address, seen === 4 ? "ipv4" : "ipv6");
    if (reason !== null) return reason;
  }
  return null;
}

function aborted(deadline: AbortSignal): Promise<typeof TIMED_OUT> {
  if (deadline.aborted) return Promise.resolve(TIMED_OUT);
  return new Promise((resolve) =>
    deadline.addEventListener("abort", () => resolve(TIMED_OUT), {
      once: true,
    }),
  );
}
