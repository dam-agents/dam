import { Locked } from "@carbon/icons-react";

/* UNIT_BOUNDARY_DESCRIPTION: a company rule as one tool access row shows it: the policy's sentence and the roles any one of which a person must hold. */
export interface ShownCompanyRule {
  readonly text: string;
  readonly roles: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: who a company rule leaves a call to, as its label says it: "only testers", "only developers or testers". */
export function companyRuleLabel(
  rule: Pick<ShownCompanyRule, "roles">,
): string {
  return `Company policy: only ${rule.roles.map((role) => `${role}s`).join(" or ")}`;
}

// UNIT_BOUNDARY_DESCRIPTION: the company security policy's rules on one row of an Agent's tool access, read-only: a lock, who the rule leaves the call to and the policy's sentence, quoted, with no control. The Agent's own rule beside it stays the owner's to change; the company rule still limits the call to the people it names, and only the policy's text changes it.
export function CompanyRuleNotes({
  rules,
  testId,
}: {
  rules: readonly ShownCompanyRule[];
  testId: string;
}) {
  if (rules.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1" data-testid={testId}>
      {rules.map((rule, i) => (
        <li
          key={`${String(i)}-${rule.text}`}
          className="flex items-start gap-1.5 text-xs text-muted-foreground"
          data-testid={`${testId}-${String(i)}`}
        >
          <Locked
            size={12}
            className="mt-0.5 shrink-0"
            aria-label="Set by the company security policy"
          />
          <span className="break-words">
            <span className="font-medium text-foreground">
              {companyRuleLabel(rule)}
            </span>
            {` · “${rule.text}”`}
          </span>
        </li>
      ))}
    </ul>
  );
}
