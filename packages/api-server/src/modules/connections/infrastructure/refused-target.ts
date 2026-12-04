import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

const LINK_LOCAL = new BlockList();
LINK_LOCAL.addSubnet("169.254.0.0", 16, "ipv4");
LINK_LOCAL.addSubnet("fe80::", 10, "ipv6");

const THIS_NETWORK = new BlockList();
THIS_NETWORK.addSubnet("0.0.0.0", 8, "ipv4");
THIS_NETWORK.addAddress("::", "ipv6");

function addressReason(
  address: string,
  family: "ipv4" | "ipv6",
): string | null {
  if (LOOPBACK.check(address, family))
    return "the address is a loopback address, and the platform does not connect to one";
  if (LINK_LOCAL.check(address, family))
    return "the address is a link-local address, and the platform does not connect to one";
  if (THIS_NETWORK.check(address, family))
    return "the address names no host, and the platform does not connect to one";
  return null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the reason the api-server does not open a
 * connection to `host`, or null when it may. Integration setup fetches what a
 * person and a provider name, so a loopback, link-local or no-host address
 * would make the api-server reach a service of its own host or of its network,
 * and a name it cannot read is refused rather than guessed at. A name is
 * resolved here, and once more when the connection opens: a name whose answer
 * changes between the two reads is not covered.
 */
export async function refusedTargetReason(
  host: string,
): Promise<string | null> {
  const bare = host.replace(/^\[|\]$/g, "");
  const family = isIP(bare);
  if (family !== 0) return addressReason(bare, family === 4 ? "ipv4" : "ipv6");
  let addresses: { address: string }[];
  try {
    addresses = await lookup(bare, { all: true });
  } catch {
    return null;
  }
  for (const { address } of addresses) {
    const seen = isIP(address);
    if (seen === 0) continue;
    const reason = addressReason(address, seen === 4 ? "ipv4" : "ipv6");
    if (reason !== null) return reason;
  }
  return null;
}
