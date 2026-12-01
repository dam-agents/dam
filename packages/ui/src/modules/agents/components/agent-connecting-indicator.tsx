import { useEffect, useState } from "react";

import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/ui/tooltip";

const SHOW_AFTER_MS = 400;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The quiet sign that a chat is still opening its
 * channel to the Agent, as on every switch between Sessions: a small spinner
 * beside the agent menu with the reason in its tooltip. It shows only once the
 * open takes longer than 400 ms, so a warm switch never flickers, and it takes
 * no room in the layout. A channel that dropped or would not open is the
 * floating reconnecting banner's, with its Retry, not this.
 */
export function AgentConnectingIndicator({ name }: { name: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  const label = `Connecting to ${name}…`;
  return (
    <Tooltip content={label}>
      <span
        role="status"
        tabIndex={0}
        aria-label={label}
        data-testid="agent-connecting-indicator"
        className="flex shrink-0 items-center px-1 text-muted-foreground"
      >
        <Spinner size={12} label={label} />
      </span>
    </Tooltip>
  );
}
