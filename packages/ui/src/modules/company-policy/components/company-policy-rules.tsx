import type { CompanyPolicy, CompanyRule } from "api-server-api";

function operationName(operation: CompanyRule["operations"][number]): string {
  return operation.operation === null
    ? operation.tool
    : `${operation.tool}.${operation.operation}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: what a rule covers, in words: the operations and the Agents it names, either "every" when it names none. */
export function coverageOf(rule: CompanyRule): string {
  const operations =
    rule.operations.length === 0
      ? "every operation"
      : rule.operations.map(operationName).join(", ");
  const agents =
    rule.agents.length === 0
      ? "every agent"
      : rule.agents.map((agent) => agent.name ?? agent.id).join(", ");
  return `${operations}, on ${agents}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: what a rule does for the roles it names, in words that tell the two kinds apart: a restrict leaves its operations to the people who hold one of the roles ("Needs the role tester."), a grant opens them to those people ("Open to the role tester."). */
export function effectOf(rule: Pick<CompanyRule, "kind" | "roles">): string {
  const roles = rule.roles.join(" or ");
  return rule.kind === "grant"
    ? `Open to the role ${roles}.`
    : `Needs the role ${roles}.`;
}

/* UNIT_BOUNDARY_DESCRIPTION: whether the rules shown are the saved version's, or an earlier version's while the latest save is being split, or none yet. */
export function rulesState(
  policy: Pick<CompanyPolicy, "version" | "rulesVersion">,
): "none" | "current" | "splitting" {
  if (policy.version === 0) return "none";
  return policy.rulesVersion === policy.version ? "current" : "splitting";
}

// UNIT_BOUNDARY_DESCRIPTION: the rules split from the company security policy, listed under its text: each sentence, what it covers, and what it does for the roles it names: a restrict needs one of them, a grant is open to them. While a newer save is being split, it says which version's rules still decide.
export function CompanyPolicyRules({ policy }: { policy: CompanyPolicy }) {
  const state = rulesState(policy);
  if (state === "none") return null;
  return (
    <div className="mt-4" data-testid="company-policy-rules">
      <h3 className="text-sm font-medium">Rules about who may do what</h3>
      {state === "splitting" && (
        <p className="mt-1 text-xs text-muted-foreground">
          {policy.rulesVersion === null
            ? `Version ${String(policy.version)} is being split into rules; until then no company rule applies.`
            : `Version ${String(policy.version)} is being split into rules; until then the rules of version ${String(policy.rulesVersion)} apply.`}
        </p>
      )}
      {policy.rules.length === 0 ? (
        state === "current" && (
          <p className="mt-1 text-xs text-muted-foreground">
            The policy holds no rule about who may do what.
          </p>
        )
      ) : (
        <ul className="mt-2 space-y-2">
          {policy.rules.map((rule, i) => (
            <li
              key={`${String(i)}-${rule.text}`}
              className="rounded-md border px-3 py-2 text-sm"
            >
              <p>{rule.text}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Covers {coverageOf(rule)}. {effectOf(rule)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
