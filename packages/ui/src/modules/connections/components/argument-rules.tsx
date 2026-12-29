import {
  type ArgumentRule,
  type ToolRule,
  wordsOfExpressions,
} from "api-server-api";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { RemoveButton } from "@/components/ui/remove-button";

import { RULE_LABEL } from "../forms/tool-rule-control.js";
import { ArgumentRuleDialog } from "./argument-rule-dialog.js";

interface Props {
  connectionId: string;
  tool: string;
  toolRule: ToolRule;
  value: readonly ArgumentRule[];
  onChange: (next: readonly ArgumentRule[]) => void;
  /* UNIT_BOUNDARY_DESCRIPTION: the rules offered; all three when absent. */
  rules?: readonly ToolRule[];
}

// UNIT_BOUNDARY_DESCRIPTION: the rules of one tool for some of its calls, chosen by a call's arguments, under the tool's own rule. A tool with none shows one button that adds the first; a tool with some shows how many and lists them, each in words, once opened. Where several match a call the strictest holds, so their order says nothing.
export function ArgumentRules({
  connectionId,
  tool,
  toolRule,
  value,
  onChange,
  rules,
}: Props) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const testId = `argument-rules-${tool}`;
  const count = value.length === 1 ? "1 rule" : `${value.length} rules`;
  const keep = (rule: ArgumentRule) => {
    onChange(
      editing === value.length
        ? [...value, rule]
        : value.map((kept, i) => (i === editing ? rule : kept)),
    );
    setEditing(null);
    setOpen(true);
  };
  const add = (
    <Button
      variant="link"
      size="inline"
      tone="muted"
      className="self-start text-xs"
      aria-label={`Add a rule for some calls of ${tool}`}
      data-testid={`${testId}-add`}
      onClick={() => setEditing(value.length)}
    >
      Add a rule for some calls
    </Button>
  );
  return (
    <div className="flex basis-full flex-col gap-1.5" data-testid={testId}>
      {value.length === 0 ? (
        add
      ) : (
        <Button
          variant="link"
          size="inline"
          className="self-start text-xs"
          aria-expanded={open}
          aria-label={`${count} for some calls of ${tool}`}
          data-testid={`${testId}-toggle`}
          onClick={() => setOpen((was) => !was)}
        >
          {`${count} for some calls`}
        </Button>
      )}
      {open && value.length > 0 && (
        <>
          <ul className="flex flex-col gap-1">
            {value.map((rule, i) => (
              <li
                key={i}
                className="flex items-start gap-2 rounded-md bg-muted/40 px-2.5 py-1.5 text-xs"
                data-testid={`${testId}-${i}`}
              >
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="font-medium">{RULE_LABEL[rule.rule]}</span>
                  {` when ${wordsOfExpressions(rule.matchExpressions)}`}
                </span>
                <Button
                  variant="link"
                  size="inline"
                  tone="muted"
                  className="text-xs"
                  aria-label={`Edit rule ${i + 1} of ${tool}`}
                  data-testid={`${testId}-${i}-edit`}
                  onClick={() => setEditing(i)}
                >
                  Edit
                </Button>
                <RemoveButton
                  label={`Remove rule ${i + 1} of ${tool}`}
                  tooltip="Remove"
                  onClick={() => onChange(value.filter((_, at) => at !== i))}
                />
              </li>
            ))}
          </ul>
          {add}
        </>
      )}
      {editing !== null && (
        <ArgumentRuleDialog
          connectionId={connectionId}
          tool={tool}
          toolRule={toolRule}
          rule={value[editing]}
          onKeep={keep}
          onClose={() => setEditing(null)}
          {...(rules ? { rules } : {})}
        />
      )}
    </div>
  );
}
