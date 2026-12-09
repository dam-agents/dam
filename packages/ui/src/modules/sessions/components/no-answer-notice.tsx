import { useNow } from "../../../hooks/use-now.js";
import { useStore } from "../../../store.js";
import { noAnswerDue } from "../lib/reply-without-answer.js";
import { QuietNotice } from "./quiet-notice.js";

const TICK_MS = 15_000;

export function NoAnswerNotice({ at }: { at: string | undefined }) {
  const lastOutputAt = useStore((s) => s.lastOutputAt);
  const now = useNow(TICK_MS);
  if (!noAnswerDue([lastOutputAt, at], now)) return null;
  return (
    <QuietNotice testId="reply-no-answer-notice">
      The agent ended its turn after this step, with no answer.
    </QuietNotice>
  );
}
