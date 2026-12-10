import { hostMatchCandidates } from "./host-match.js";
import {
  canonicalEgressHost,
  PLATFORM_ENVIRONMENTS_SOURCE,
  type RuleVerdict,
} from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: one rule as the copy reads it: what the gate matches on, and its verdict and source. */
export interface CopyRule {
  host: string;
  port?: number;
  method: string;
  pathPattern: string;
  verdict: RuleVerdict;
  source: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: a rule to write on the sub-agent: the parent's rule, as it is. */
export interface CopiedRule {
  host: string;
  port?: number;
  method: string;
  pathPattern: string;
  verdict: RuleVerdict;
}

export type HostCopyRefusal =
  | { reason: "wildcard-host" }
  | { reason: "no-rule" }
  | { reason: "platform-rule" }
  | { reason: "sub-agent-deny" }
  | { reason: "clash" };

export type HostCopy =
  | { ok: true; host: string; rules: CopiedRule[] }
  | { ok: false; refusal: HostCopyRefusal };

const atHost = (host: string) => (rule: { host: string }) =>
  canonicalEgressHost(rule.host.trim()) === host;

/* UNIT_BOUNDARY_DESCRIPTION: the match key the store keeps one active rule per: the host, the port, the method and the path pattern. Two rules with one key match the same requests. */
const keyOf = (rule: CopyRule): string =>
  [
    canonicalEgressHost(rule.host.trim()),
    rule.port ?? 0,
    rule.method,
    rule.pathPattern,
  ].join("\u0000");

/* UNIT_BOUNDARY_DESCRIPTION: what a parent's copy of its network rules for one named host writes on its sub-agent, or why it is refused. The gate decides a request by the rules of its exact host before any wildcard host, so the copy takes every rule the parent holds for exactly that host, its denies with its allows, and no other. A copied rule of the exact host outranks every rule of a wildcard host, so it could lift a deny the owner set on the sub-agent for a wildcard that covers the host. The copy is therefore refused when the sub-agent holds a deny for the host, for a wildcard that covers it, or for every host. On a sub-agent that holds no such deny, every request it lets through afterwards is one its parent lets through, or one it let through before, and every request it denied stays denied. The copy is also refused where the sub-agent holds a rule with the match key of a parent's rule and the other verdict, since a deny can match a path in any letter case and an allow cannot. A rule the sub-agent already holds as the parent does is not written twice, and a copy with nothing left to write changes nothing, so it is never refused for a deny; a deny an earlier copy wrote would otherwise refuse every copy after it. A wildcard host, a host the parent has no rule for, and the platform's own rule are refused. */
export function hostCopy(
  named: string,
  parentRules: readonly CopyRule[],
  subRules: readonly CopyRule[],
): HostCopy {
  const host = canonicalEgressHost(named.trim());
  if (host === "" || host.includes("*"))
    return { ok: false, refusal: { reason: "wildcard-host" } };
  const parentAt = parentRules.filter(atHost(host));
  if (parentAt.length === 0)
    return { ok: false, refusal: { reason: "no-rule" } };
  if (parentAt.some((rule) => rule.source === PLATFORM_ENVIRONMENTS_SOURCE))
    return { ok: false, refusal: { reason: "platform-rule" } };
  const subAt = subRules.filter(atHost(host));
  const held = new Map(subAt.map((rule) => [keyOf(rule), rule.verdict]));
  const rules: CopiedRule[] = [];
  let clash = false;
  for (const rule of parentAt) {
    const twin = held.get(keyOf(rule));
    if (twin === rule.verdict) continue;
    if (twin !== undefined) clash = true;
    rules.push({
      host: rule.host,
      ...(rule.port !== undefined ? { port: rule.port } : {}),
      method: rule.method,
      pathPattern: rule.pathPattern,
      verdict: rule.verdict,
    });
  }
  if (rules.length === 0) return { ok: true, host, rules };
  const speaking = new Set(hostMatchCandidates(host));
  if (
    subRules.some(
      (rule) =>
        rule.verdict !== "allow" &&
        speaking.has(canonicalEgressHost(rule.host.trim())),
    )
  )
    return { ok: false, refusal: { reason: "sub-agent-deny" } };
  if (clash) return { ok: false, refusal: { reason: "clash" } };
  rules.sort(
    (a, b) => Number(a.verdict === "allow") - Number(b.verdict === "allow"),
  );
  return { ok: true, host, rules };
}
