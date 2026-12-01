import { Tooltip } from "@/components/ui/tooltip";

import { formatBytes } from "../../../lib/format-size.js";
import type { AgentUsage } from "../utils/sandbox-subtitle.js";

/** `plain`: text alone, for a card that is one button and so holds nothing focusable. */
export function UsagePairs({
  usage,
  plain = false,
}: {
  usage: AgentUsage;
  plain?: boolean;
}) {
  return (
    <>
      {usage.memoryBytes !== null && (
        <UsagePair
          word="memory"
          what="Memory used by this agent"
          bytes={usage.memoryBytes}
          plain={plain}
        />
      )}
      {usage.storageBytes !== null && (
        <UsagePair
          word="storage"
          what="Storage used by this agent"
          bytes={usage.storageBytes}
          plain={plain}
        />
      )}
    </>
  );
}

function UsagePair({
  word,
  what,
  bytes,
  plain,
}: {
  word: string;
  what: string;
  bytes: number;
  plain: boolean;
}) {
  const amount = formatBytes(bytes);
  if (plain)
    return (
      <span title={what} className="tabular-nums">
        {amount} {word}
      </span>
    );
  return (
    <Tooltip side="top" content={what}>
      <span
        tabIndex={0}
        aria-label={`${what}: ${amount}`}
        className="inline-flex items-center rounded-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {amount} {word}
      </span>
    </Tooltip>
  );
}
