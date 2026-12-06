import type {
  GrantToolAccess,
  GrantToolAnswer,
  ToolAnswerRule,
  ToolOperationNames,
  ToolRule,
} from "api-server-api";
import { useState } from "react";
import { match } from "ts-pattern";

import { Badge } from "@/components/ui/badge";
import { DisclosureToggle } from "@/components/ui/disclosure";

import {
  CompanyRuleNotes,
  type ShownCompanyRule,
} from "../../company-policy/components/company-rule-note.js";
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

function exceptionWord(rule: ToolRule): string {
  return match(rule)
    .with("allow", () => "allowed")
    .with("ask", () => "asks")
    .with("ask_once", () => "asks once")
    .with("block", () => "blocked")
    .exhaustive();
}

function exceptionsLine(
  exceptions: readonly { name: string; rule: ToolRule }[],
): string | null {
  if (exceptions.length === 0) return null;
  const count = `${exceptions.length} ${exceptions.length === 1 ? "exception" : "exceptions"}`;
  const named = exceptions
    .map(({ name, rule }) => `${name} ${exceptionWord(rule)}`)
    .join(", ");
  return `${count}: ${named}`;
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
}

/* UNIT_BOUNDARY_DESCRIPTION: the company rules that cover the Agent on this Connection, by tool and operation (null for the whole tool), read-only. */
export type CompanyRulesOfTools = readonly (ShownCompanyRule & {
  readonly tool: string;
  readonly operation: string | null;
})[];

function companyNode(
  company: CompanyRulesOfTools | undefined,
  tool: string,
  operation: string | null,
  testId: string,
) {
  const rules = (company ?? []).filter(
    (rule) => rule.tool === tool && rule.operation === operation,
  );
  return rules.length > 0 ? (
    <CompanyRuleNotes rules={rules} testId={testId} />
  ) : null;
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

// UNIT_BOUNDARY_DESCRIPTION: one group of an MCP connection's tools in the tool access dialog: its Allow, Ask always, Ask once or Block rule and how many tools it holds, with the remembered answer of an Ask once rule and its Ask again. Opened, it lists each tool with its own rule; a tool that differs from its group is an exception with a reset, and a closed group names its exceptions, those of operations included. A tool that does several things through its arguments lists its operations under it, each with its own remembered answer. The write group also lists every tool with its own rule that the tool list does not name, so no rule the gateway applies is hidden. A company rule that covers a tool or an operation shows under it, read-only, and a group holding one opens at once.
export function ToolRuleGroup({
  group,
  access,
  tools,
  operations,
  onChange,
  defaultOpen = false,
  remembered,
  company,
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
  const line = exceptionsLine(exceptions);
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
        <ToolRuleControl
          value={access[group]}
          onChange={(rule) =>
            onChange(withGroupRule(access, group, rule, tools))
          }
          label={title}
          testId={`tool-group-${group}-rule`}
        />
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
              company={companyNode(
                company,
                name,
                null,
                `tool-rule-${name}-company`,
              )}
              operationCompany={(operation) =>
                companyNode(
                  company,
                  name,
                  operation,
                  `tool-operation-${name}-${operation}-company`,
                )
              }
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
