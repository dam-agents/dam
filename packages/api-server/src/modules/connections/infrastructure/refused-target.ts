import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

const LINK_LOCAL = new BlockList();
LINK_LOCAL.addSubnet("169.254.0.0", 16, "ipv4");
LINK_LOCAL.addSubnet("fe80::", 10, "ipv6");

const NO_HOST = new BlockList();
NO_HOST.addSubnet("0.0.0.0", 8, "ipv4");
NO_HOST.addAddress("::", "ipv6");

const PRIVATE = new BlockList();
PRIVATE.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE.addSubnet("192.168.0.0", 16, "ipv4");
PRIVATE.addSubnet("100.64.0.0", 10, "ipv4");
PRIVATE.addSubnet("fc00::", 7, "ipv6");

const TIMED_OUT = Symbol("timed out");

let allowPrivateTargets = false;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the install's switch for the addresses inside its
 * own network. Off by default, so Connection setup reaches only an address the
 * internet can route to, whatever the api-server itself can reach. The chart
 * value `connections.outbound.allowPrivateTargets` turns it on for an install
 * that runs the service the Connection names.
 */
export function configureOutboundTargets(opts: {
  allowPrivateTargets: boolean;
}): void {
  allowPrivateTargets = opts.allowPrivateTargets;
}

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

function addressReason(
  address: string,
  family: "ipv4" | "ipv6",
): string | null {
  if (LOOPBACK.check(address, family))
    return "the address is a loopback address, and the platform does not connect to one";
  if (LINK_LOCAL.check(address, family))
    return "the address is a link-local address, and the platform does not connect to one";
  if (NO_HOST.check(address, family))
    return "the address names no host, and the platform does not connect to one";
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
 * and once more when the connection opens: a name that does not resolve is left
 * to the connection, a name whose answer changes between the two reads is not
 * covered, and a name that does not answer before `deadline` is refused.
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
    lookup(bare, { all: true }).then(
      (addresses) => addresses,
      () => null,
    ),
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
