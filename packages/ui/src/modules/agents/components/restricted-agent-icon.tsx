import { Locked } from "@carbon/icons-react";

export function RestrictedAgentIcon() {
  return (
    <span
      role="img"
      aria-label="Restricted agent"
      data-testid="sidebar-agent-restricted"
      className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground"
    >
      <Locked size={14} aria-hidden />
    </span>
  );
}
