import { Callout } from "@/components/ui/callout";

// UNIT_BOUNDARY_DESCRIPTION: what the tool access dialog says about the connection's tool list: that it is being read again, or why the last read failed. A failed read keeps the old list in use. It shows nothing while the list is fine.
export function ToolListStatus({
  refreshing,
  problem,
}: {
  refreshing: boolean;
  problem: string | undefined;
}) {
  if (refreshing) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Refreshing the tool list…
      </p>
    );
  }
  if (!problem) return null;
  return (
    <Callout tone="warning" size="sm" data-testid="tool-access-list-error">
      Couldn&apos;t read the tool list: {problem}
    </Callout>
  );
}
