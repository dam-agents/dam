import { canonicalEgressHost } from "api-server-api";

import { hostMatchCandidates } from "./host-match.js";

// UNIT_BOUNDARY_DESCRIPTION: which entry of the install's list of hosts inside the organization speaks for a request's host: the host itself or a `*.parent` wildcard, read as a stored egress rule's host is. The bare `*` never counts, so no entry makes every host inside. Null when the host is outside.
export function insideHostFor(
  insideHosts: readonly string[],
  requestHost: string,
): string | null {
  const candidates = hostMatchCandidates(
    canonicalEgressHost(requestHost),
  ).filter((candidate) => candidate !== "*");
  return (
    insideHosts.find((inside) =>
      candidates.includes(canonicalEgressHost(inside)),
    ) ?? null
  );
}
