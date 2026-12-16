import { Locked } from "@carbon/icons-react";
import type { ToolRule } from "api-server-api";
import { match } from "ts-pattern";

import { HintTooltip, Tooltip } from "@/components/ui/tooltip";

/* UNIT_BOUNDARY_DESCRIPTION: a policy rule as one tool access row shows it: the policy's sentence, the roles it names, whether it grants the row to people who hold one of them or restricts it to them (a restrict where no kind is given), and the policy it comes from, the company's unless it is the Agent's own. */
export interface ShownCompanyRule {
  readonly text: string;
  readonly roles: readonly string[];
  readonly kind?: "grant" | "restrict";
  readonly policy?: "company" | "agent";
}

const isGrant = (rule: Pick<ShownCompanyRule, "kind">) => rule.kind === "grant";

function policyLabel(rule: Pick<ShownCompanyRule, "policy">): string {
  return rule.policy === "agent" ? "Agent policy" : "Company policy";
}

function policyName(rule: Pick<ShownCompanyRule, "policy">): string {
  return rule.policy === "agent"
    ? "this agent's policy"
    : "the company security policy";
}

/* UNIT_BOUNDARY_DESCRIPTION: what a policy rule does with a call, as its label says it: a restrict, who it leaves the call to ("Company policy · only testers", "Agent policy · only developers or testers"); a grant, whom it opens the call to ("Company policy · developers or testers may"). */
export function companyRuleLabel(
  rule: Pick<ShownCompanyRule, "roles" | "kind" | "policy">,
): string {
  const roles = rule.roles.map((role) => `${role}s`).join(" or ");
  return isGrant(rule)
    ? `${policyLabel(rule)} · ${roles} may`
    : `${policyLabel(rule)} · only ${roles}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the accessible name of the owner's own control on a row a company rule covers, so a screen reader tells it from the company's: "Your rule for add_issue_comment", "Your rule for issue_write close". */
export function ownRuleLabel(scope: string): string {
  return `Your rule for ${scope}`;
}

function roleSetOf(roles: readonly string[]): readonly string[] {
  return [...new Set(roles)];
}

function roleSetKey(roles: readonly string[]): string {
  return JSON.stringify([...roleSetOf(roles)].sort());
}

/* UNIT_BOUNDARY_DESCRIPTION: the distinct role sets of some company rules, each set without repeats, in the order they first come: two rules that need the same roles need them once. */
function distinctRoleSets(
  rules: readonly Pick<ShownCompanyRule, "roles">[],
): readonly (readonly string[])[] {
  const sets = new Map<string, readonly string[]>();
  for (const rule of rules) {
    const key = roleSetKey(rule.roles);
    if (!sets.has(key)) sets.set(key, roleSetOf(rule.roles));
  }
  return [...sets.values()];
}

/* UNIT_BOUNDARY_DESCRIPTION: a policy sentence as a row shows it once, with its kind and policy and the distinct role sets of every rule split from it. */
export interface ShownSentence {
  readonly text: string;
  readonly kind?: "grant" | "restrict";
  readonly policy?: "company" | "agent";
  readonly roleSets: readonly (readonly string[])[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the rules of one row by sentence, each distinct sentence of each policy once, the Agent's own policy's above the company's, each in the order they first come, merging the rules that share it, such as an operation's rule and the Agent's rule split from the same sentence. */
export function sentencesOf(
  rules: readonly ShownCompanyRule[],
): readonly ShownSentence[] {
  const byText = new Map<string, ShownCompanyRule[]>();
  for (const rule of rules) {
    const key = `${rule.policy ?? "company"}\n${rule.text}`;
    byText.set(key, [...(byText.get(key) ?? []), rule]);
  }
  const agentFirst = [...byText.values()].sort(
    (a, b) =>
      Number(a[0]!.policy !== "agent") - Number(b[0]!.policy !== "agent"),
  );
  return agentFirst.map((same) => ({
    text: same[0]!.text,
    ...(same[0]!.kind ? { kind: same[0]!.kind } : {}),
    ...(same[0]!.policy ? { policy: same[0]!.policy } : {}),
    roleSets: distinctRoleSets(same),
  }));
}

function sentenceLabel(sentence: ShownSentence): string {
  return sentence.roleSets
    .map((roles) =>
      companyRuleLabel({
        roles,
        ...(sentence.kind ? { kind: sentence.kind } : {}),
        ...(sentence.policy ? { policy: sentence.policy } : {}),
      }),
    )
    .join(" and ");
}

function personOf(roles: readonly string[]): string {
  const named = roles.join(" or ");
  return `${/^[aeiou]/i.test(named) ? "an" : "a"} ${named}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: what decides a row's own mode: the Agent's description, with its words; the setting of a person ("you" for the viewer, else their email); the Default of its group, by the group's title; or, for an operation without a rule of its own, its tool's rule. */
export type RuleSource =
  | { readonly kind: "description"; readonly reason: string | null }
  | {
      readonly kind: "setting";
      readonly by: "you" | string;
      readonly at: string | null;
    }
  | { readonly kind: "default"; readonly group: string }
  | { readonly kind: "tool"; readonly tool: string };

/* UNIT_BOUNDARY_DESCRIPTION: the tooltip line that names where a row's own rule comes from, in the company lines' style: "Agent description · “<its words>”", "Your setting · last changed Dec 7, 3:27 PM" or "<email>'s setting · last changed …"; null for a row that follows its Default or its tool. */
export function sourceLine(source: RuleSource): string | null {
  return match(source)
    .with({ kind: "description" }, ({ reason }) =>
      reason ? `Agent description · “${reason}”` : "Agent description",
    )
    .with({ kind: "setting" }, ({ by, at }) => {
      const whose = by === "you" ? "Your setting" : `${by}'s setting`;
      return at ? `${whose} · last changed ${at}` : whose;
    })
    .otherwise(() => null);
}

function sourceText(source: RuleSource): string {
  return match(source)
    .with({ kind: "description" }, () => "this agent's description")
    .with({ kind: "setting" }, ({ by }) =>
      by === "you" ? "your setting" : `${by}'s setting`,
    )
    .with({ kind: "default" }, ({ group }) => `the default for ${group}`)
    .with({ kind: "tool" }, ({ tool }) => `${tool}'s rule`)
    .exhaustive();
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a grant of a policy opens a row: some grant covers it, the row's own mode does not allow, and the mode is not a rule a person set, the row's own or that of the tool it follows (`ownRule`): a grant opens what a Default or the description gave. */
function opens(
  rules: readonly Pick<ShownCompanyRule, "kind">[],
  rule: ToolRule,
  ownRule: boolean,
): boolean {
  return rules.some(isGrant) && rule !== "allow" && !ownRule;
}

/* UNIT_BOUNDARY_DESCRIPTION: the policy rules that matter on a row, of those that cover it: a grant matters where it opens the row (see `opens`); a restrict where a call could get through, by the row's own mode or by a grant that opens it. A row none matters on shows no policy. */
export function rulesThatMatter(
  rules: readonly ShownCompanyRule[],
  rule: ToolRule,
  ownRule: boolean,
): readonly ShownCompanyRule[] {
  const opened = opens(rules, rule, ownRule);
  return [
    ...(opened ? rules.filter(isGrant) : []),
    ...(rule !== "block" || opened ? rules.filter((r) => !isGrant(r)) : []),
  ];
}

/* UNIT_BOUNDARY_DESCRIPTION: the roles every restrict leaves a call to: those all of them name; null where no restrict covers it. */
function restrictedRoles(
  restricts: readonly Pick<ShownCompanyRule, "roles">[],
): string[] | null {
  if (restricts.length === 0) return null;
  return restricts
    .slice(1)
    .reduce<string[]>(
      (kept, rule) => kept.filter((role) => rule.roles.includes(role)),
      [...new Set(restricts[0]!.roles)],
    );
}

function thenOf(rule: ToolRule): string {
  return match(rule)
    .with("allow", () => "allowed")
    .with("ask", () => "asked every time")
    .with("ask_once", () => "asked the first time")
    .with("block", () => "blocked")
    .exhaustive();
}

/* UNIT_BOUNDARY_DESCRIPTION: what a call of a covered row gets where a grant opens it: the grant's people first, allowed by its policy, narrowed to the roles every restrict leaves the call to, then anyone else the restricts leave it to, by the row's own rule and what decides it: "In effect: a developer or tester, allowed by the company security policy; anyone else, blocked by the default for tools that post or change", "In effect: a developer, allowed by the company security policy; a tester, asked every time by the default for tools that post or change". */
function openedLine(
  rules: readonly Pick<ShownCompanyRule, "roles" | "kind" | "policy">[],
  rule: ToolRule,
  by: string,
): string {
  const grants = rules.filter(isGrant);
  const restricted = restrictedRoles(rules.filter((r) => !isGrant(r)));
  const opened = [...new Set(grants.flatMap((g) => g.roles))].filter(
    (role) => restricted === null || restricted.includes(role),
  );
  const rest =
    restricted === null
      ? null
      : restricted.filter((role) => !opened.includes(role));
  const parts = [
    ...(opened.length > 0
      ? [`${personOf(opened)}, allowed by ${policyName(grants[0]!)}`]
      : []),
    ...(rest === null
      ? [
          `${opened.length > 0 ? "anyone else" : "anyone"}, ${thenOf(rule)} by ${by}`,
        ]
      : rest.length > 0
        ? [`${personOf(rest)}, ${thenOf(rule)} by ${by}`]
        : []),
  ];
  return parts.length > 0
    ? `In effect: ${parts.join("; ")}`
    : "In effect: blocked";
}

/* UNIT_BOUNDARY_DESCRIPTION: what a call of a covered row gets, the policy rules that matter and the row's own rule taken together, the strictest winning, and what decides the row's own rule (`source`). Where a grant opens the row, see `openedLine`. Otherwise: "In effect: blocked by this agent's description" (its words go on the source line, see `sourceLine`), "In effect: a developer or tester, allowed by your setting", with no person where no company rule is given, "In effect: asked the first time by your setting", "… asked every time by <email>'s setting", "… asked the first time by the default for tools that post or change", "… by issue_write's rule". Every covering restrict must be met, and rules that need the same roles are named once, so two rules for testers give "a tester". The row's rule never loosens a restrict, so a person the restrict names gets the row's rule and anyone else is refused; `ownRule` says whether the row's mode is a rule a person set, its own or that of the tool it follows, which a grant never loosens. */
export function inEffectLine(
  rules: readonly Pick<ShownCompanyRule, "roles" | "kind" | "policy">[],
  rule: ToolRule,
  source: RuleSource,
  ownRule = false,
): string {
  const by = sourceText(source);
  if (opens(rules, rule, ownRule)) return openedLine(rules, rule, by);
  if (rule === "block") return `In effect: blocked by ${by}`;
  const who = distinctRoleSets(rules.filter((r) => !isGrant(r)))
    .map(personOf)
    .join(" and ");
  return who
    ? `In effect: ${who}, ${thenOf(rule)} by ${by}`
    : `In effect: ${thenOf(rule)} by ${by}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the accessible name of a lock that shows policy rules: "Set by the company security policy", "Set by this agent's policy", or both where rules of both show. */
export function policyLockLabel(
  rules: readonly Pick<ShownCompanyRule, "policy">[],
): string {
  const agent = rules.some((rule) => rule.policy === "agent");
  const company = rules.some((rule) => rule.policy !== "agent");
  if (agent && company)
    return "Set by this agent's policy and the company security policy";
  return agent
    ? "Set by this agent's policy"
    : "Set by the company security policy";
}

// UNIT_BOUNDARY_DESCRIPTION: the policy rules on one row of an Agent's tool access, read-only, each distinct sentence once, the Agent's own policy's above the company's: a lock, who the rule leaves the call to, the policy's sentence, quoted, and that it can't be changed here, with no control. The Agent's own rule beside it stays the owner's to change; the company rule still limits the call to the people it names, and only the policy's text changes it.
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
      {sentencesOf(rules).map((sentence, i) => (
        <li
          key={`${String(i)}-${sentence.text}`}
          className="flex items-start gap-1.5 text-xs text-muted-foreground"
          data-testid={`${testId}-${String(i)}`}
        >
          <Locked
            size={12}
            className="mt-0.5 shrink-0"
            aria-label={policyLockLabel([sentence])}
          />
          <span className="break-words">
            <span className="font-medium text-foreground">
              {sentenceLabel(sentence)}
            </span>
            {` · “${sentence.text}” · can't be changed here`}
          </span>
        </li>
      ))}
    </ul>
  );
}

// UNIT_BOUNDARY_DESCRIPTION: on a tool or an operation a policy rule covers and matters on, the rules as a small lock only, named "Set by the company security policy", "Set by this agent's policy" or both (see `policyLockLabel`). Its tooltip, on hover and on focus, gives each distinct sentence of the rules once, the Agent's own policy's first ("Agent policy · only testers · “<sentence>”", then "Company policy · developers or testers may · “<sentence>”"), then where the row's own rule comes from (`sourceLine`), then, in bold, what is in effect, the rules and the row's own rule taken together, with what decides that rule (see `inEffectLine`); the description's words show only here, never on the row; `ownRule` says whether the row's mode is a rule a person set, its own or that of the tool it follows, which a grant never loosens. `testId` is the lock's; the tooltip's text takes `<testId>-tooltip`.
export function CompanyRuleIcon({
  rules,
  rule,
  ownRule,
  source,
  testId,
}: {
  rules: readonly ShownCompanyRule[];
  rule: ToolRule;
  ownRule: boolean;
  source: RuleSource;
  testId: string;
}) {
  if (rules.length === 0) return null;
  return (
    <HintTooltip
      label={policyLockLabel(rules)}
      data-testid={testId}
      className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      content={
        <span className="flex flex-col gap-1" data-testid={`${testId}-tooltip`}>
          {sentencesOf(rules).map((sentence, i) => (
            <span key={`${String(i)}-${sentence.text}`}>
              {`${sentenceLabel(sentence)} · “${sentence.text}”`}
            </span>
          ))}
          <SourceAndEffect
            rules={rules}
            rule={rule}
            source={source}
            ownRule={ownRule}
          />
        </span>
      }
    >
      <Locked size={12} aria-hidden />
    </HintTooltip>
  );
}

function SourceAndEffect({
  rules,
  rule,
  source,
  ownRule = false,
}: {
  rules: readonly ShownCompanyRule[];
  rule: ToolRule;
  source: RuleSource;
  ownRule?: boolean;
}) {
  const line = sourceLine(source);
  return (
    <>
      {line && <span>{line}</span>}
      <strong className="font-semibold">
        {inEffectLine(rules, rule, source, ownRule)}
      </strong>
    </>
  );
}

// UNIT_BOUNDARY_DESCRIPTION: on a tool or an operation with a rule of its own and no company rule that matters, a small lock, as on a row a company rule covers, named "Why this rule" so a screen reader tells it from the company's,, whose tooltip, on hover and on focus, is where the rule comes from ("Agent description · “<its words>”", "Your setting · last changed …") and, in bold, what is in effect ("In effect: blocked by this agent's description", "In effect: asked the first time by your setting"). `testId` is the button's; the tooltip's text takes `<testId>-tooltip`.
export function WhyRuleIcon({
  rule,
  source,
  testId,
}: {
  rule: ToolRule;
  source: RuleSource;
  testId: string;
}) {
  return (
    <Tooltip
      content={
        <span className="flex flex-col gap-1" data-testid={`${testId}-tooltip`}>
          <SourceAndEffect rules={[]} rule={rule} source={source} />
        </span>
      }
    >
      <button
        type="button"
        aria-label="Why this rule"
        className="inline-flex cursor-help items-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        data-testid={testId}
      >
        <Locked size={12} aria-hidden />
      </button>
    </Tooltip>
  );
}
