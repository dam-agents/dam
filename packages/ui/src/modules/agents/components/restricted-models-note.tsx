import { Locked } from "@carbon/icons-react";

import { cn } from "@/lib/utils";

import { useAgent } from "../api/queries.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The line every model and provider list of a
 * Restricted Agent shows, so the person knows why only internal models are
 * there. Renders nothing for any other agent.
 */
export function RestrictedModelsNote({
  agentId,
  className,
}: {
  agentId: string | null;
  className?: string;
}) {
  const restricted = useAgent(agentId)?.restricted === true;
  if (!restricted) return null;
  return (
    <p
      data-testid="restricted-models-note"
      className={cn(
        "flex items-center gap-1.5 text-sm text-muted-foreground",
        className,
      )}
    >
      <Locked size={14} aria-hidden className="shrink-0" />
      Restricted agent runs internal models only
    </p>
  );
}
