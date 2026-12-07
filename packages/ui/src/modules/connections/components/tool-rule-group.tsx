import type {
  GrantToolAccess,
  GrantToolAnswer,
  ToolAnswerRule,
  ToolOperationNames,
} from "api-server-api";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { DisclosureToggle } from "@/components/ui/disclosure";

import type { ShownCompanyRule } from "../../company-policy/components/company-rule-note.js";
import { ToolRuleControl } from "../forms/tool-rule-control.js";
import {
  exceptionsOf,
  type ListedTools,
  operationsOf,
  shownAnswerOf,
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
import { RememberedAnswer } from "./remembered-answer.js";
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

interface Props {
  group: ToolGroup;
  access: GrantToolAccess;
  tools: ListedTools;
  operations: ToolOperationNames;
  onChange: (next: GrantToolAccess) => void;
  defaultOpen?: boolean;
  remembered?: ToolAnswers;
  company?: CompanyRulesOfTools;
  agentWide?: readonly ShownCompanyRule[];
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

// UNIT_BOUNDARY_DESCRIPTION: one group of an MCP connection's tools in the tool access dialog: its Allow, Ask always, Ask once or Block rule, captioned "Default", for tools without their own rule, such as tools the server adds later, and named "Default for tools that read" or "Default for tools that post or change", how many tools it holds and how many of them have their own rule, with the remembered answer of an Ask once rule and its Ask again. Opened, it lists each tool with its own rule; a tool that differs from its group is an exception with a reset. A tool that does several things through its arguments lists its operations under it, each with its own remembered answer. The write group also lists every tool with its own rule that the tool list does not name, so no rule the gateway applies is hidden. A tool or an operation a company rule covers, of the whole Agent included, shows a lock beside its control; a group holding a tool a company rule names opens at once.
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
  const defaultLabel = `Default for ${title.charAt(0).toLowerCase()}${title.slice(1)}`;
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
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
        <div className="min-w-0 flex-[1_1_200px]">
          <DisclosureToggle
            open={open}
            onToggle={() => setOpen((was) => !was)}
            chevronClassName="text-muted-foreground"
            testId={`tool-group-${group}-toggle`}
            className="rounded-sm text-sm font-semibold text-foreground"
          >
            {title}
            <Badge variant="muted" size="sm" className="font-mono">
              {groupTools.length}
            </Badge>
          </DisclosureToggle>
          {line && (
            <p
              className="mt-0.5 break-words pl-6 text-xs text-muted-foreground"
              data-testid={`tool-group-${group}-exceptions`}
            >
              {line}
            </p>
          )}
          {groupAnswer && <div className="mt-0.5 pl-6">{groupAnswer}</div>}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-0.5">
          <span
            className="text-xs font-medium text-foreground"
            data-testid={`tool-group-${group}-rule-caption`}
          >
            Default
          </span>
          <span
            className="text-right text-xs text-muted-foreground"
            data-testid={`tool-group-${group}-rule-hint`}
          >
            for tools without their own rule, such as tools the server adds
            later
          </span>
          <ToolRuleControl
            value={access[group]}
            onChange={(rule) =>
              onChange(withGroupRule(access, group, rule, tools))
            }
            label={defaultLabel}
            testId={`tool-group-${group}-rule`}
          />
        </div>
      </div>
      {open && groupTools.length > 0 && (
        <ul className="divide-y divide-border-hairline border-t border-border-hairline px-3">
          {groupTools.map(({ name, listed }) => (
            <ToolRuleRow
              key={name}
              name={name}
              listed={listed}
              rule={toolRuleOf(access, name, tools)}
              exception={exceptionNames.has(name)}
              onChange={(rule) =>
                onChange(withToolRule(access, name, rule, tools))
              }
              onReset={() => onChange(withoutException(access, name))}
              company={companyOf(company, agentWide, name, null)}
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
                )
              }
              onOperationReset={(operation) =>
                onChange(
                  withoutOperationException(access, name, operation, tools),
                )
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}
