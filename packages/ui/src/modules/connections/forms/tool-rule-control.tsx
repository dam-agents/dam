import type { ToolRule } from "api-server-api";

import { Select } from "@/components/ui/select";

import { TOOL_RULES } from "../lib/grant-tool-access.js";

export const RULE_LABEL: Record<ToolRule, string> = {
  allow: "Allow",
  ask: "Ask",
  block: "Block",
};

interface Props {
  value: ToolRule;
  onChange: (rule: ToolRule) => void;
  label: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the rules offered; all three when absent. A Restricted Agent's write tools are offered no Allow. */
  rules?: readonly ToolRule[];
  testId?: string;
}

// UNIT_BOUNDARY_DESCRIPTION: the Allow, Ask or Block choice for one tool, as a quiet dropdown so that a long tool list stays easy to scan.
export function ToolRuleControl({
  value,
  onChange,
  label,
  rules = TOOL_RULES,
  testId,
}: Props) {
  return (
    <div className="w-24 shrink-0">
      <Select
        variant="ghost"
        size="sm"
        value={value}
        onChange={(event) => {
          const rule = rules.find((r) => r === event.target.value);
          if (rule) onChange(rule);
        }}
        aria-label={label}
        data-testid={testId}
      >
        {rules.map((rule) => (
          <option key={rule} value={rule}>
            {RULE_LABEL[rule]}
          </option>
        ))}
      </Select>
    </div>
  );
}
