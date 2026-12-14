import { PLATFORM_ENVIRONMENTS_SOURCE } from "./types.js";

const PASSTHROUGH_PORT = 443;

/* UNIT_BOUNDARY_DESCRIPTION: a rule needs the inspected chain only for what the passthrough chain cannot check: a method, a path, or a port other than 443. Passthrough dials 443 and its check already reads the request as TLS on 443, so a rule that names 443 holds there like one that names no port. */
function needsL7Promotion(
  method: string,
  pathPattern: string,
  port?: number,
): boolean {
  return (
    method !== "*" ||
    pathPattern !== "*" ||
    (port != null && port !== PASSTHROUGH_PORT)
  );
}

export interface PromotionRule {
  host: string;
  method: string;
  pathPattern: string;
  port?: number;
  source: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the hosts an Agent's gateway inspects. A Connection's rule and the platform's rule for the Environments domain promote none: the gateway serves each through the chain that carries its credential, and drops an inspected chain for the same host, so promoting it would only restart the gateway. */
export function promotedHosts(rules: readonly PromotionRule[]): string[] {
  const hosts = rules
    .filter((r) => r.host !== "*")
    .filter((r) => !r.source.startsWith("connection:"))
    .filter((r) => r.source !== PLATFORM_ENVIRONMENTS_SOURCE)
    .filter((r) => needsL7Promotion(r.method, r.pathPattern, r.port))
    .map((r) => r.host);
  return [...new Set(hosts)].sort();
}

export interface GatewayRestartImpact {
  promoted: string[];
  demoted: string[];
  willRestart: boolean;
}

interface GatewayRestartImpactInput {
  current: readonly (PromotionRule & { id: string })[];
  adds?: readonly PromotionRule[];
  removeIds?: readonly string[];
}

export function gatewayRestartImpact(
  input: GatewayRestartImpactInput,
): GatewayRestartImpact {
  const removed = new Set(input.removeIds ?? []);
  const before = promotedHosts(input.current);
  const after = promotedHosts([
    ...input.current.filter((r) => !removed.has(r.id)),
    ...(input.adds ?? []),
  ]);
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const promoted = after.filter((h) => !beforeSet.has(h));
  const demoted = before.filter((h) => !afterSet.has(h));
  return {
    promoted,
    demoted,
    willRestart: promoted.length > 0 || demoted.length > 0,
  };
}
