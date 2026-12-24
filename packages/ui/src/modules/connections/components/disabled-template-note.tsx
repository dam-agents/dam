import type { ConnectionView } from "api-server-api";

export function DisabledTemplateNote({
  connection,
}: {
  connection: Pick<ConnectionView, "id" | "disabledReason">;
}) {
  if (!connection.disabledReason) return null;
  return (
    <p
      className="mt-0.5 text-xs text-muted-foreground"
      data-testid={`catalog-connection-disabled-${connection.id}`}
    >
      {connection.disabledReason}
    </p>
  );
}
