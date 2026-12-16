import { Button } from "@/components/ui/button";

/* UNIT_BOUNDARY_DESCRIPTION: the Reset of a rule a person set on a scope the Agent's description has a rule for: it puts the description's rule back in the draft. */
export interface RuleReset {
  readonly onReset: () => void;
}

// UNIT_BOUNDARY_DESCRIPTION: the "Reset to the description" of one tool's or one operation's rule, named with the tool or operation it resets.
export function RuleResetButton({
  scope,
  reset,
  testId,
}: {
  scope: string;
  reset: RuleReset;
  testId: string;
}) {
  return (
    <Button
      variant="link"
      size="inline"
      tone="muted"
      className="font-sans text-xs"
      onClick={reset.onReset}
      aria-label={`Reset ${scope} to the description`}
      data-testid={testId}
    >
      Reset to the description
    </Button>
  );
}
