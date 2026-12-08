import { WarningAlt } from "@carbon/icons-react";
import type { ConnectionView } from "api-server-api";

import { Badge } from "@/components/ui/badge";

import { FULL_ACCESS_LABEL, fullAccessLine } from "../lib/github-access.js";

type Marked = Pick<ConnectionView, "id" | "authKind" | "fullAccess">;

export function FullAccessMark({
  connection,
  status,
  tone,
}: {
  connection: Marked;
  status?: string;
  tone?: "danger" | "warning";
}) {
  if (!connection.fullAccess) return null;
  return (
    <Badge
      variant={tone ?? "danger"}
      className="shrink-0 gap-1"
      title={fullAccessLine(connection)}
      data-testid={`connection-full-access-${connection.id}`}
    >
      <WarningAlt size={12} aria-hidden />
      {FULL_ACCESS_LABEL}
      {status && ` · ${status}`}
    </Badge>
  );
}
