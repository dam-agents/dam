import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";

const CONNECTING_AFTER_MS = 400;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The chat header's sign that the chat is still
 * opening its channel to the Agent, as on a switch between Sessions: a muted
 * Connecting badge among the Agent's other statuses, the Agent named in its
 * title. It shows only once the open takes longer than 400 ms, counted from
 * when this badge mounts, so the chat keys it by Session and a warm switch
 * never flickers. A channel that dropped or would not open is the floating
 * reconnecting banner's, with its Retry, not this.
 */
export function AgentConnectingBadge({ name }: { name: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), CONNECTING_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <Badge
      variant="muted"
      role="status"
      title={`Connecting to ${name}…`}
      data-testid="agent-channel-badge"
      data-state="connecting"
    >
      Connecting
    </Badge>
  );
}
