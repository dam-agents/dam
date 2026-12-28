import type { ReactNode } from "react";

import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

import { ACCESS_PRESETS, type AccessPreset } from "../lib/grant-tool-access.js";

export type AccessChoice = AccessPreset | "custom";

const CHOICES: readonly AccessChoice[] = [...ACCESS_PRESETS, "custom"];

const CHOICE_COPY: Record<
  AccessChoice,
  { label: string; description: string }
> = {
  "read-only": {
    label: "Read only",
    description: "It can read. Everything else is blocked.",
  },
  "ask-before-changes": {
    label: "Ask before changes",
    description:
      "It reads freely and asks you before it posts or changes anything.",
  },
  "allow-everything": {
    label: "Allow everything",
    description: "It never asks.",
  },
  custom: {
    label: "Custom",
    description: "Choose Allow, Ask or Block for each tool.",
  },
};

interface Props {
  value: AccessChoice;
  onChange: (choice: AccessChoice) => void;
  /* UNIT_BOUNDARY_DESCRIPTION: why Allow everything cannot be picked, shown in place of its description; it can be picked when absent. */
  allowUnavailable?: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the tool list, shown under Custom while it is picked. */
  children: ReactNode;
}

// UNIT_BOUNDARY_DESCRIPTION: the one choice of what an Agent may do with an MCP connection's tools: three presets that hold for every tool, or Custom, which opens the tool list.
export function ToolAccessChoice({
  value,
  onChange,
  allowUnavailable,
  children,
}: Props) {
  return (
    <RadioGroup
      aria-label="Tool access"
      value={value}
      onValueChange={(next) => {
        const choice = CHOICES.find((c) => c === next);
        if (choice) onChange(choice);
      }}
      className="gap-0 divide-y divide-border rounded-lg border border-border"
    >
      {CHOICES.map((choice) => {
        const { label, description } = CHOICE_COPY[choice];
        const unavailable =
          choice === "allow-everything" ? allowUnavailable : undefined;
        return (
          <div key={choice}>
            <RadioGroupItem
              value={choice}
              label={label}
              description={unavailable ?? description}
              disabled={unavailable !== undefined}
              testId={`tool-access-${choice}`}
              className="rounded-lg p-4"
            />
            {choice === "custom" && value === "custom" && (
              <div className="pb-4 pl-[42px] pr-4">{children}</div>
            )}
          </div>
        );
      })}
    </RadioGroup>
  );
}
