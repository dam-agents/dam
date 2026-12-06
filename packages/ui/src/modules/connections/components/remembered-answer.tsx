import type { GrantToolAnswer } from "api-server-api";

import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format-time";

import { getUser } from "../../../auth.js";

interface Props {
  answer: GrantToolAnswer;
  label: string;
  pending: boolean;
  onAskAgain: () => void;
  testId: string;
}

function whoOf(answer: GrantToolAnswer): string {
  if (answer.answeredBy === getUser()?.profile.sub) return "you";
  return answer.answeredByEmail ?? "someone who uses this Agent";
}

// UNIT_BOUNDARY_DESCRIPTION: the remembered answer of an Ask once rule in the tool access dialog: its verdict, who gave it and when, with Ask again, which forgets it so the rule's next call asks again.
export function RememberedAnswer({
  answer,
  label,
  pending,
  onAskAgain,
  testId,
}: Props) {
  const verdict = answer.verdict === "allow" ? "Allowed" : "Denied";
  const when = formatDateTime(answer.answeredAt, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <p
      className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"
      data-testid={testId}
      data-verdict={answer.verdict}
    >
      <span data-testid={`${testId}-text`}>
        {`Remembered: ${verdict} by ${whoOf(answer)} on ${when}`}
      </span>
      <Button
        variant="link"
        size="inline"
        tone="muted"
        className="text-xs"
        disabled={pending}
        onClick={onAskAgain}
        aria-label={`Ask again for ${label}`}
        data-testid={`${testId}-ask-again`}
      >
        Ask again
      </Button>
    </p>
  );
}
