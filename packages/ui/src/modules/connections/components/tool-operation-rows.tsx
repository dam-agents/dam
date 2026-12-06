import type { ToolRule } from "api-server-api";
import { type ReactNode, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DisclosureToggle } from "@/components/ui/disclosure";

import {
  CoveredRuleLines,
  OwnRuleCaption,
  ownRuleLabel,
  rulesThatMatter,
  type ShownCompanyRule,
} from "../../company-policy/components/company-rule-note.js";
import { ToolRuleControl } from "../forms/tool-rule-control.js";
import type { ToolOperation } from "../lib/grant-tool-access.js";

interface Props {
  tool: string;
  operations: readonly ToolOperation[];
  onChange: (operation: string, rule: ToolRule) => void;
  onReset: (operation: string) => void;
  answerOf?: (operation: string) => ReactNode;
  originOf?: (operation: string) => ReactNode;
  companyOf?: (operation: string) => readonly ShownCompanyRule[];
  toolOwnRule?: boolean;
}

// UNIT_BOUNDARY_DESCRIPTION: the operations of one tool that does several things through its arguments, under that tool's row in the tool access dialog, such as close, reopen, assign, label, edit and create for `issue_write`. Each has the same mode control as a tool; an operation without its own rule follows its tool's rule, and one with its own rule is an exception with a reset, and, for an Ask once rule, its remembered answer with Ask again. An operation whose rule the grant stores says where it came from. An operation a policy rule covers, where the rule matters (see `rulesThatMatter`; an operation without its own rule follows its tool's, which is the tool's own rule where it has one), captions its own control "Your rule", named "Your rule for <tool> <operation>", and shows under it the company rule, read-only, and what is in effect, the two taken together. The list also opens at once where a company rule covers an operation. The list opens at once where an operation already has its own rule, so no exception is hidden.
export function ToolOperationRows({
  tool,
  operations,
  onChange,
  onReset,
  answerOf = () => null,
  originOf = () => null,
  companyOf = () => [],
  toolOwnRule = false,
}: Props) {
  const exceptions = operations.filter((operation) => operation.exception);
  const [open, setOpen] = useState(
    exceptions.length > 0 ||
      operations.some(({ name }) => companyOf(name).length > 0),
  );
  return (
    <div className="basis-full pb-1 pl-4">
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
          className="mt-1 divide-y divide-border-hairline border-l border-border-hairline pl-3"
          data-testid={`tool-rule-${tool}-operations`}
        >
          {operations.map(({ name, rule, exception }) => {
            const ownRule = exception || toolOwnRule;
            const shown = rulesThatMatter(companyOf(name), rule, ownRule);
            const covered = shown.length > 0;
            return (
              <li
                key={name}
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-1.5"
                data-testid={`tool-operation-${tool}-${name}`}
                data-exception={exception ? "true" : undefined}
              >
                <span className="flex min-w-0 flex-[1_1_160px] flex-wrap items-center gap-2 font-mono text-xs text-foreground">
                  {name}
                  {exception && (
                    <>
                      <Badge variant="accent" size="sm" className="font-sans">
                        exception
                      </Badge>
                      <Button
                        variant="link"
                        size="inline"
                        tone="muted"
                        className="font-sans text-xs"
                        onClick={() => onReset(name)}
                        aria-label={`Reset ${tool} ${name}`}
                        data-testid={`tool-operation-${tool}-${name}-reset`}
                      >
                        Reset
                      </Button>
                    </>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {covered && (
                    <OwnRuleCaption testId={`tool-operation-${tool}-${name}`} />
                  )}
                  <ToolRuleControl
                    value={rule}
                    onChange={(next) => onChange(name, next)}
                    label={
                      covered
                        ? ownRuleLabel(`${tool} ${name}`)
                        : `${tool} ${name}`
                    }
                    quiet={!exception}
                    testId={`tool-operation-${tool}-${name}-rule`}
                  />
                </span>
                {covered && (
                  <div className="basis-full">
                    <CoveredRuleLines
                      rules={shown}
                      rule={rule}
                      ownRule={ownRule}
                      testId={`tool-operation-${tool}-${name}`}
                    />
                  </div>
                )}
                {originOf(name) && (
                  <div className="basis-full">{originOf(name)}</div>
                )}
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
