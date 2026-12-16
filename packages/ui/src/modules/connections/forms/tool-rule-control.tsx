import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import type { ToolRule } from "api-server-api";

import { cn } from "@/lib/utils";

import { TOOL_RULES } from "../lib/grant-tool-access.js";

const RULE_LABEL: Record<ToolRule, string> = {
  allow: "Allow",
  ask: "Ask always",
  ask_once: "Ask once",
  block: "Block",
};

const RULE_DOT: Record<ToolRule, string> = {
  allow: "bg-success",
  ask: "bg-warning",
  ask_once: "bg-warning",
  block: "bg-danger",
};

interface Props {
  value: ToolRule;
  onChange: (rule: ToolRule) => void;
  label: string;
  quiet?: boolean;
  testId?: string;
  inherited?: InheritedRule;
}

/* UNIT_BOUNDARY_DESCRIPTION: the fifth choice of a tool's or an operation's control, "Default": the rule the row follows without a rule of its own (its group's Default, or its tool's rule for an operation), whether the row has no rule of its own now, and what choosing it does, which removes the row's own rule. */
export interface InheritedRule {
  readonly rule: ToolRule;
  readonly selected: boolean;
  readonly onSelect: () => void;
}

const DEFAULT_VALUE = "default";

// UNIT_BOUNDARY_DESCRIPTION: the Allow, Ask always, Ask once or Block choice for a group of tools or for one tool, as one row of four. A tool's or an operation's control has a fifth choice, "Default (<the rule it follows>)", selected while the row has no rule of its own; choosing it removes the row's own rule. A group's control has no Default. A quiet control is a row that only follows, so its choice does not stand out.
export function ToolRuleControl({
  value,
  onChange,
  label,
  quiet = false,
  testId,
  inherited,
}: Props) {
  const items: readonly { value: string; label: string; dot: ToolRule }[] = [
    ...TOOL_RULES.map((rule) => ({
      value: rule as string,
      label: RULE_LABEL[rule],
      dot: rule,
    })),
    ...(inherited
      ? [
          {
            value: DEFAULT_VALUE,
            label: `Default (${RULE_LABEL[inherited.rule]})`,
            dot: inherited.rule,
          },
        ]
      : []),
  ];
  const selected = inherited?.selected ? DEFAULT_VALUE : value;
  return (
    <RadioGroupPrimitive.Root
      value={selected}
      onValueChange={(next) => {
        if (next === DEFAULT_VALUE) {
          inherited?.onSelect();
          return;
        }
        const rule = TOOL_RULES.find((r) => r === next);
        if (rule) onChange(rule);
      }}
      orientation="horizontal"
      aria-label={label}
      data-testid={testId}
      className="inline-flex shrink-0 gap-0.5 rounded-lg bg-muted p-0.5"
    >
      {items.map((item) => (
        <RadioGroupPrimitive.Item
          key={item.value}
          value={item.value}
          data-testid={testId && `${testId}-${item.value}`}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-sm font-medium text-muted-foreground ring-offset-background transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
            "data-[state=checked]:text-foreground",
            !quiet &&
              "data-[state=checked]:bg-card data-[state=checked]:ring-1 data-[state=checked]:ring-border",
          )}
        >
          <span
            aria-hidden
            className={cn(
              "size-2 rounded-full opacity-35",
              RULE_DOT[item.dot],
              selected === item.value && "opacity-100",
            )}
          />
          {item.label}
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroupPrimitive.Root>
  );
}
