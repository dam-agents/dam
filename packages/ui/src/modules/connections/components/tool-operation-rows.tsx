import type { ToolRule } from "api-server-api";
import { type ReactNode, useState } from "react";

import { DisclosureToggle } from "@/components/ui/disclosure";

import {
  CompanyRuleIcon,
  ownRuleLabel,
  type RuleSource,
  rulesThatMatter,
  type ShownCompanyRule,
  WhyRuleIcon,
} from "../../company-policy/components/company-rule-note.js";
import { ToolRuleControl } from "../forms/tool-rule-control.js";
import type { ToolOperation } from "../lib/grant-tool-access.js";
import { type RuleReset, RuleResetButton } from "./rule-reset.js";
import { UNASKED_ROW, UnaskedMark } from "./unasked-mark.js";

interface Props {
  tool: string;
  operations: readonly ToolOperation[];
  onChange: (operation: string, rule: ToolRule) => void;
  onDefault?: (operation: string) => void;
  inherited: ToolRule;
  changes?: boolean;
  resetOf?: (operation: string) => RuleReset | null;
  markOf?: (operation: string) => ReactNode;
  answerOf?: (operation: string) => ReactNode;
  companyOf?: (operation: string) => readonly ShownCompanyRule[];
  toolOwnRule?: boolean;
  sourceOf: (operation: string) => RuleSource;
  openAtOnce?: boolean;
}

// UNIT_BOUNDARY_DESCRIPTION: the operations of one tool that does several things through its arguments, under that tool's row in the tool access dialog, such as close, reopen, assign, label, edit and create for `issue_write`. Each has the same mode control as a tool, and the same warning where it is allowed and its tool does not only read; an operation without its own rule follows its tool's rule, which its fifth choice, "Default (<its tool's rule>)", shows and selects; choosing it removes the operation's own rule. Under the control, a rule a person set shows who changed it and when, and an Ask once rule its remembered answer with Ask again; a rule a person set where the description has a rule of its own has "Reset to the description". An operation a policy rule covers, where the rule matters (see `rulesThatMatter`; an operation without its own rule follows its tool's, which is the tool's own rule where it has one), shows a lock beside its control, whose tooltip gives the rules that matter and what is in effect, and its control is named "Your rule for <tool> <operation>". The list opens at once where an operation already has its own rule, so none is hidden, and where the caller asks, as for an operation a company rule names.
export function ToolOperationRows({
  tool,
  operations,
  onChange,
  onDefault = () => {},
  inherited,
  changes = false,
  resetOf = () => null,
  markOf = () => null,
  answerOf = () => null,
  companyOf = () => [],
  toolOwnRule = false,
  sourceOf,
  openAtOnce = false,
}: Props) {
  const exceptions = operations.filter((operation) => operation.exception);
  const [open, setOpen] = useState(exceptions.length > 0 || openAtOnce);
  return (
    <div className="basis-full pb-1">
      <DisclosureToggle
        open={open}
        onToggle={() => setOpen((was) => !was)}
        chevronSize={14}
        chevronClassName="text-muted-foreground"
        testId={`tool-rule-${tool}-operations-toggle`}
        className="rounded-sm text-xs text-muted-foreground"
      >
        {`${operations.length} operations`}
        {exceptions.length > 0 && ` · ${exceptions.length} with their own rule`}
      </DisclosureToggle>
      {open && (
        <ul
          className="mt-1 divide-y divide-border-hairline border-l border-border-hairline pl-2"
          data-testid={`tool-rule-${tool}-operations`}
        >
          {operations.map(({ name, rule, exception }) => {
            const ownRule = exception || toolOwnRule;
            const shown = rulesThatMatter(companyOf(name), rule, ownRule);
            const covered = shown.length > 0;
            const reset = resetOf(name);
            const mark = markOf(name);
            return (
              <li
                key={name}
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-1.5"
                data-testid={`tool-operation-${tool}-${name}`}
                data-exception={exception ? "true" : undefined}
              >
                <span className="flex min-w-0 flex-[1_1_160px] flex-wrap items-center gap-2 font-mono text-xs text-foreground">
                  {name}
                  {reset && (
                    <RuleResetButton
                      scope={`${tool} ${name}`}
                      reset={reset}
                      testId={`tool-operation-${tool}-${name}-reset`}
                    />
                  )}
                  {changes && rule === "allow" && (
                    <UnaskedMark
                      label={UNASKED_ROW}
                      testId={`tool-operation-${tool}-${name}-unasked`}
                    />
                  )}
                  {exception && !covered && (
                    <WhyRuleIcon
                      rule={rule}
                      source={sourceOf(name)}
                      testId={`tool-operation-${tool}-${name}-why`}
                    />
                  )}
                  {covered && (
                    <CompanyRuleIcon
                      rules={shown}
                      rule={rule}
                      ownRule={ownRule}
                      source={sourceOf(name)}
                      testId={`tool-operation-${tool}-${name}-company`}
                    />
                  )}
                </span>
                <ToolRuleControl
                  value={rule}
                  onChange={(next) => onChange(name, next)}
                  label={
                    covered
                      ? ownRuleLabel(`${tool} ${name}`)
                      : `${tool} ${name}`
                  }
                  quiet={!exception}
                  inherited={{
                    rule: inherited,
                    selected: !exception,
                    onSelect: () => onDefault(name),
                  }}
                  testId={`tool-operation-${tool}-${name}-rule`}
                />
                {mark && <div className="basis-full">{mark}</div>}
                {exception && answerOf(name) && (
                  <div className="basis-full">{answerOf(name)}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
