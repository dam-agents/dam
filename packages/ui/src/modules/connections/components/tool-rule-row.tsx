import type { ArgumentRule, ToolRule } from "api-server-api";

import { Badge } from "@/components/ui/badge";

import { ToolRuleControl } from "../forms/tool-rule-control.js";
import { ArgumentRules } from "./argument-rules.js";

interface Props {
  connectionId: string;
  name: string;
  listed: boolean;
  rule: ToolRule;
  onChange: (rule: ToolRule) => void;
  argumentRules: readonly ArgumentRule[];
  onArgumentRules: (next: readonly ArgumentRule[]) => void;
  rules?: readonly ToolRule[];
}

// UNIT_BOUNDARY_DESCRIPTION: one tool in the tool access dialog with its Allow, Ask or Block choice. A tool with its own rule that the tool list does not name is marked as such, because its rule holds at the gateway even though the list does not show the tool. Under the tool are its rules for some calls.
export function ToolRuleRow({
  connectionId,
  name,
  listed,
  rule,
  onChange,
  argumentRules,
  onArgumentRules,
  rules,
}: Props) {
  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1"
      data-testid={`tool-rule-${name}`}
    >
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2 break-all font-mono text-xs text-foreground">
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
      </span>
      <ToolRuleControl
        value={rule}
        onChange={onChange}
        label={name}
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
