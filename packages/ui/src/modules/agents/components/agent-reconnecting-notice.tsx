import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

export function AgentReconnectingNotice({
  name,
  state,
  onRetry,
}: {
  name: string;
  state: "lost" | "connecting";
  onRetry?: () => void;
}) {
  const lost = state === "lost";
  return (
    <div
      role="status"
      className="pointer-events-auto flex w-fit max-w-full items-center gap-2 rounded-full border border-border bg-background/95 px-3 py-1.5 text-xs text-muted-foreground shadow-md backdrop-blur"
      data-testid="agent-reconnecting-notice"
    >
      <Spinner size={12} label={lost ? "Reconnecting" : "Connecting"} />
      <span>
        {lost ? "Reconnecting" : "Connecting"} to {name}…
      </span>
      {onRetry && (
        <Button variant="link" size="inline" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}
