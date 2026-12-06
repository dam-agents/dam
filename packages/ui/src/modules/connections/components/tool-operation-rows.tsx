import type { ToolRule } from "api-server-api";
import { type ReactNode, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DisclosureToggle } from "@/components/ui/disclosure";

import { ToolRuleControl } from "../forms/tool-rule-control.js";
import type { ToolOperation } from "../lib/grant-tool-access.js";

interface Props {
  tool: string;
  operations: readonly ToolOperation[];
  onChange: (operation: string, rule: ToolRule) => void;
  onReset: (operation: string) => void;
  answerOf?: (operation: string) => ReactNode;
  companyOf?: (operation: string) => ReactNode;
}

// UNIT_BOUNDARY_DESCRIPTION: the operations of one tool that does several things through its arguments, under that tool's row in the tool access dialog, such as close, reopen, assign, label, edit and create for `issue_write`. Each has the same mode control as a tool; an operation without its own rule follows its tool's rule, and one with its own rule is an exception with a reset, and, for an Ask once rule, its remembered answer with Ask again. An operation a company rule covers shows it, read-only, beside its own control. The list also opens at once where a company rule covers an operation. The list opens at once where an operation already has its own rule, so no exception is hidden.
export function ToolOperationRows({
  tool,
  operations,
  onChange,
  onReset,
  answerOf = () => null,
  companyOf = () => null,
}: Props) {
  const exceptions = operations.filter((operation) => operation.exception);
  const [open, setOpen] = useState(
    exceptions.length > 0 || operations.some(({ name }) => companyOf(name)),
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
          {operations.map(({ name, rule, exception }) => (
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
              <ToolRuleControl
                value={rule}
                onChange={(next) => onChange(name, next)}
                label={`${tool} ${name}`}
                quiet={!exception}
                testId={`tool-operation-${tool}-${name}-rule`}
              />
              {companyOf(name) && (
                <div className="basis-full">{companyOf(name)}</div>
              )}
              {exception && answerOf(name) && (
                <div className="basis-full">{answerOf(name)}</div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
