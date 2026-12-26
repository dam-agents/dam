import type { ArgumentRule, ToolRule } from "api-server-api";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { ToolRuleControl } from "../forms/tool-rule-control.js";
import { ArgumentRules } from "./argument-rules.js";

interface Props {
  connectionId: string;
  name: string;
  listed: boolean;
  rule: ToolRule;
  exception: boolean;
  onChange: (rule: ToolRule) => void;
  onReset: () => void;
  argumentRules: readonly ArgumentRule[];
  onArgumentRules: (next: readonly ArgumentRule[]) => void;
  rules?: readonly ToolRule[];
}

// UNIT_BOUNDARY_DESCRIPTION: one tool in the tool access dialog with its Allow, Ask or Block control. A tool with its own rule that the tool list does not name is marked as such and can always be reset, because its rule holds at the gateway even though the list does not show the tool. Under the tool are its rules for some calls, which a reset leaves alone.
export function ToolRuleRow({
  connectionId,
  name,
  listed,
  rule,
  exception,
  onChange,
  onReset,
  argumentRules,
  onArgumentRules,
  rules,
}: Props) {
  const resettable = exception || (!listed && argumentRules.length === 0);
  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-1.5"
      data-testid={`tool-rule-${name}`}
      data-exception={exception ? "true" : undefined}
    >
      <span className="flex min-w-0 flex-[1_1_180px] flex-wrap items-center gap-2 break-all font-mono text-xs text-foreground">
        {name}
        {!listed && (
          <Badge
            variant="warning"
            size="sm"
            className="font-sans"
            data-testid={`tool-rule-${name}-unlisted`}
          >
            not in the tool list
          </Badge>
        )}
        {exception && (
          <Badge variant="accent" size="sm" className="font-sans">
            exception
          </Badge>
        )}
        {resettable && (
          <Button
            variant="link"
            size="inline"
            tone="muted"
            className="font-sans text-xs"
            onClick={onReset}
            aria-label={`Reset ${name}`}
            data-testid={`tool-rule-${name}-reset`}
          >
            Reset
          </Button>
        )}
      </span>
      <ToolRuleControl
        value={rule}
        onChange={onChange}
        label={name}
        quiet={!exception}
        {...(rules ? { rules } : {})}
        testId={`tool-rule-${name}-rule`}
      />
      <ArgumentRules
        connectionId={connectionId}
        tool={name}
        toolRule={rule}
        value={argumentRules}
        onChange={onArgumentRules}
        {...(rules ? { rules } : {})}
      />
    </li>
  );
}
