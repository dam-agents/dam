import type {
  GrantToolAccess,
  GrantToolAnswer,
  GrantToolOrigin,
  ToolAnswerRule,
  ToolOperationNames,
} from "api-server-api";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { DisclosureToggle } from "@/components/ui/disclosure";

import { getUser } from "../../../auth.js";
import type {
  RuleSource,
  ShownCompanyRule,
} from "../../company-policy/components/company-rule-note.js";
import { ToolRuleControl } from "../forms/tool-rule-control.js";
import {
  answerRuleKey,
  exceptionsOf,
  type ListedTools,
  operationsOf,
  overrideOf,
  savedOriginOf,
  shownAnswerOf,
  shownOriginOf,
  TOOL_GROUP_TITLE,
  type ToolGroup,
  toolRuleOf,
  toolsOfGroup,
  withGroupRule,
  withOperationRule,
  withoutException,
  withoutOperationException,
  withToolRule,
} from "../lib/grant-tool-access.js";
import { changedAtText, OwnerRuleMark } from "./owner-rule-mark.js";
import { RememberedAnswer } from "./remembered-answer.js";
import type { RuleReset } from "./rule-reset.js";
import { ToolRuleRow } from "./tool-rule-row.js";

function ownRulesLine(withOwn: number, of: number): string | null {
  if (withOwn === 0) return null;
  return `${withOwn} of ${of} ${withOwn === 1 ? "has its own rule" : "have their own rule"}`;
}

export interface ToolAnswers {
  answers: readonly GrantToolAnswer[];
  saved: GrantToolAccess;
  pending: boolean;
  onAskAgain: (rule: ToolAnswerRule) => void;
}

export interface ToolOrigins {
  origins: readonly GrantToolOrigin[];
  saved: GrantToolAccess;
  resets?: ReadonlySet<string>;
}

/* UNIT_BOUNDARY_DESCRIPTION: what the person did to one rule in the draft, which the save sends beside the access: picked a mode by hand (`chosen`), reset it to the description's (`reset`), or chose Default, which removes the rule and so undoes either. */
export interface RuleChoice {
  scope: ToolAnswerRule;
  kind: "chosen" | "reset" | "default";
}

interface Props {
  group: ToolGroup;
  access: GrantToolAccess;
  tools: ListedTools;
  operations: ToolOperationNames;
  onChange: (next: GrantToolAccess, choice: RuleChoice) => void;
  defaultOpen?: boolean;
  remembered?: ToolAnswers;
  company?: CompanyRulesOfTools;
  agentWide?: readonly ShownCompanyRule[];
  origins?: ToolOrigins;
}

/* UNIT_BOUNDARY_DESCRIPTION: the company rules that cover the Agent on this Connection, by tool and operation (null for the whole tool), read-only. */
export type CompanyRulesOfTools = readonly (ShownCompanyRule & {
  readonly tool: string;
  readonly operation: string | null;
})[];

function companyOf(
  company: CompanyRulesOfTools | undefined,
  agentWide: readonly ShownCompanyRule[] | undefined,
  tool: string,
  operation: string | null,
): readonly ShownCompanyRule[] {
  return [
    ...(agentWide ?? []),
    ...(company ?? []).filter(
      (rule) =>
        rule.tool === tool &&
        (rule.operation === null || rule.operation === operation),
    ),
  ];
}

/* UNIT_BOUNDARY_DESCRIPTION: what decides one row's mode, for the "In effect" line of its company tooltip: its own rule's origin (the description, with its words, or the setting of whoever set it, with when, the viewer's for a rule the draft changed, not yet saved), or, without a rule of its own, `follows`: its group's Default, or its tool's rule for an operation. */
function ruleSourceOf(
  origins: ToolOrigins | undefined,
  draft: GrantToolAccess,
  scope: ToolAnswerRule,
  own: boolean,
  follows: RuleSource,
): RuleSource {
  if (!own) return follows;
  const origin = origins
    ? shownOriginOf(origins.origins, origins.saved, draft, scope)
    : null;
  if (origin?.origin === "description")
    return { kind: "description", reason: origin.reason ?? null };
  if (!origin) return { kind: "setting", by: "you", at: null };
  return {
    kind: "setting",
    by:
      origin.setBy === getUser()?.profile.sub
        ? "you"
        : (origin.setByEmail ?? "someone who uses this Agent"),
    at: changedAtText(origin.setAt),
  };
}

function markNode(
  origins: ToolOrigins | undefined,
  draft: GrantToolAccess,
  rule: ToolAnswerRule,
  testId: string,
) {
  if (!origins || origins.resets?.has(answerRuleKey(rule))) return null;
  const origin = shownOriginOf(origins.origins, origins.saved, draft, rule);
  if ("group" in rule && origin?.chosen === false) return null;
  return origin?.origin === "user" ? (
    <OwnerRuleMark origin={origin} testId={testId} />
  ) : null;
}

/* UNIT_BOUNDARY_DESCRIPTION: the "Reset to the description" of one tool's or operation's rule, or null for none: only a rule a person set, on a scope the Agent's description has a rule for, has one, also one whose mode equals the description's, and none once the draft has reset it. Choosing Default is how any rule goes back to the default. */
function resetOf(opts: {
  origins: ToolOrigins | undefined;
  scope: ToolAnswerRule;
  toDescription: (rule: ToolRuleOf) => void;
}): RuleReset | null {
  if (!opts.origins || opts.origins.resets?.has(answerRuleKey(opts.scope)))
    return null;
  const origin = savedOriginOf(opts.origins.origins, opts.scope);
  if (origin?.origin !== "user" || !origin.described) return null;
  const { rule } = origin.described;
  return { onReset: () => opts.toDescription(rule) };
}

type ToolRuleOf = ReturnType<typeof toolRuleOf>;

function answerNode(
  remembered: ToolAnswers | undefined,
  draft: GrantToolAccess,
  rule: ToolAnswerRule,
  label: string,
  testId: string,
) {
  if (!remembered) return null;
  const answer = shownAnswerOf(
    remembered.answers,
    remembered.saved,
    draft,
    rule,
  );
  return answer ? (
    <RememberedAnswer
      answer={answer}
      label={label}
      pending={remembered.pending}
      onAskAgain={() => remembered.onAskAgain(rule)}
      testId={testId}
    />
  ) : null;
}

// UNIT_BOUNDARY_DESCRIPTION: one group of an MCP connection's tools in the tool access dialog: its Allow, Ask always, Ask once or Block rule, captioned "Default", for tools without their own rule, such as tools the server adds later, and named "Default for tools that read" or "Default for tools that post or change", how many tools it holds and how many of them have their own rule, with who changed a rule a person set and when (on a group, only once a person chose its rule, never on the rules a new grant starts with), and the remembered answer of an Ask once rule and its Ask again. Opened, it lists each tool with its own control, whose fifth choice, Default, follows the group; a rule a person set shows who changed it and when, and may reset to the description's (see `resetOf`). A tool that does several things through its arguments lists its operations under it, each the same way. The write group also lists every tool with its own rule that the tool list does not name, so no rule the gateway applies is hidden. A tool or an operation a company rule covers, of the whole Agent included, shows a lock beside its control; a group holding a tool a company rule names opens at once.
export function ToolRuleGroup({
  group,
  access,
  tools,
  operations,
  onChange,
  defaultOpen = false,
  remembered,
  company,
  agentWide,
  origins,
}: Props) {
  const [open, setOpen] = useState(
    defaultOpen ||
      (company ?? []).some((rule) =>
        toolsOfGroup(access, tools, group).some(
          (tool) => tool.name === rule.tool,
        ),
      ),
  );
  const title = TOOL_GROUP_TITLE[group];
  const groupTools = toolsOfGroup(access, tools, group);
  const exceptions = exceptionsOf(access, group, tools, operations);
  const exceptionNames = new Set(exceptions.map((e) => e.name));
  const line = ownRulesLine(
    groupTools.filter(
      ({ name }) =>
        exceptionNames.has(name) ||
        operationsOf(access, name, tools, operations).some((o) => o.exception),
    ).length,
    groupTools.length,
  );
  const groupName = `${title.charAt(0).toLowerCase()}${title.slice(1)}`;
  const defaultLabel = `Default for ${groupName}`;
  const followsGroup: RuleSource = { kind: "default", group: groupName };
  const groupMark = markNode(
    origins,
    access,
    { group },
    `tool-group-${group}-changed`,
  );
  const groupAnswer = answerNode(
    remembered,
    access,
    { group },
    title,
    `tool-group-${group}-answer`,
  );
  return (
    <div
      className="rounded-lg border border-border"
      data-testid={`tool-group-${group}`}
    >
      <div className="flex flex-col gap-1 px-3 py-2.5">
        <DisclosureToggle
          open={open}
          onToggle={() => setOpen((was) => !was)}
          chevronClassName="text-muted-foreground"
          testId={`tool-group-${group}-toggle`}
          className="self-start rounded-sm text-sm font-semibold text-foreground"
        >
          {title}
          <Badge variant="muted" size="sm" className="font-mono">
            {groupTools.length}
          </Badge>
        </DisclosureToggle>
        <div className="flex min-w-0 flex-col items-start gap-1 pl-6">
          <p className="break-words text-xs">
            <span
              className="font-medium text-foreground"
              data-testid={`tool-group-${group}-rule-caption`}
            >
              Default
            </span>
            <span aria-hidden className="text-muted-foreground">
              {" · "}
            </span>
            <span
              className="text-muted-foreground"
              data-testid={`tool-group-${group}-rule-hint`}
            >
              for tools without their own rule, such as tools the server adds
              later
            </span>
          </p>
          <span className="flex items-center gap-2">
            <ToolRuleControl
              value={access[group]}
              onChange={(rule) =>
                onChange(withGroupRule(access, group, rule, tools), {
                  scope: { group },
                  kind: "chosen",
                })
              }
              label={defaultLabel}
              testId={`tool-group-${group}-rule`}
            />
          </span>
          {(line || groupMark) && (
            <p className="break-words text-xs text-muted-foreground">
              {line && (
                <span data-testid={`tool-group-${group}-exceptions`}>
                  {line}
                </span>
              )}
              {line && groupMark && " · "}
              {groupMark}
            </p>
          )}
          {groupAnswer}
        </div>
      </div>
      {open && groupTools.length > 0 && (
        <ul className="divide-y divide-border-hairline border-t border-border-hairline px-2">
          {groupTools.map(({ name, listed }) => (
            <ToolRuleRow
              key={name}
              name={name}
              listed={listed}
              rule={toolRuleOf(access, name, tools)}
              exception={exceptionNames.has(name)}
              own={overrideOf(access, name) !== undefined}
              onChange={(rule) =>
                onChange(withToolRule(access, name, rule, tools), {
                  scope: { tool: name },
                  kind: "chosen",
                })
              }
              inherited={access[group]}
              onDefault={() =>
                onChange(withoutException(access, name), {
                  scope: { tool: name },
                  kind: "default",
                })
              }
              reset={resetOf({
                origins,
                scope: { tool: name },
                toDescription: (rule) =>
                  onChange(withToolRule(access, name, rule, tools), {
                    scope: { tool: name },
                    kind: "reset",
                  }),
              })}
              mark={markNode(
                origins,
                access,
                { tool: name },
                `tool-rule-${name}-changed`,
              )}
              operationMark={(operation) =>
                markNode(
                  origins,
                  access,
                  { tool: name, operation },
                  `tool-operation-${name}-${operation}-changed`,
                )
              }
              company={companyOf(company, agentWide, name, null)}
              source={ruleSourceOf(
                origins,
                access,
                { tool: name },
                overrideOf(access, name) !== undefined,
                followsGroup,
              )}
              operationSource={(operation) =>
                ruleSourceOf(
                  origins,
                  access,
                  { tool: name, operation },
                  operationsOf(access, name, tools, operations).find(
                    (o) => o.name === operation,
                  )?.exception ?? false,
                  overrideOf(access, name) !== undefined
                    ? { kind: "tool", tool: name }
                    : followsGroup,
                )
              }
              operationCompany={(operation) =>
                companyOf(company, agentWide, name, operation)
              }
              operationsOpen={(company ?? []).some(
                (rule) => rule.tool === name && rule.operation !== null,
              )}
              answer={
                exceptionNames.has(name)
                  ? answerNode(
                      remembered,
                      access,
                      { tool: name },
                      name,
                      `tool-rule-${name}-answer`,
                    )
                  : null
              }
              operationAnswer={(operation) =>
                answerNode(
                  remembered,
                  access,
                  { tool: name, operation },
                  `${name} ${operation}`,
                  `tool-operation-${name}-${operation}-answer`,
                )
              }
              operations={operationsOf(access, name, tools, operations)}
              onOperationChange={(operation, rule) =>
                onChange(
                  withOperationRule(access, name, operation, rule, tools),
                  { scope: { tool: name, operation }, kind: "chosen" },
                )
              }
              onOperationDefault={(operation) =>
                onChange(
                  withoutOperationException(access, name, operation, tools),
                  { scope: { tool: name, operation }, kind: "default" },
                )
              }
              operationReset={(operation) =>
                resetOf({
                  origins,
                  scope: { tool: name, operation },
                  toDescription: (rule) =>
                    onChange(
                      withOperationRule(access, name, operation, rule, tools),
                      { scope: { tool: name, operation }, kind: "reset" },
                    ),
                })
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}
