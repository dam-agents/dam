import { type CarbonIconType, Notification } from "@carbon/icons-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { ArtifactIcon } from "../../artifacts/lib/artifact-icon.js";
import type { SidePanelTab } from "../lib/side-panel.js";

const APP_SIDE_PANEL_TABS: readonly {
  tab: SidePanelTab;
  label: string;
  icon: CarbonIconType;
}[] = [
  { tab: "artifacts", label: "Artifacts", icon: ArtifactIcon },
  { tab: "approvals", label: "Approvals", icon: Notification },
];

export interface SidePanelBadge {
  count: number;
  label: string;
  tone?: "warning" | "neutral";
}

export interface SidePanelTabProps {
  active: SidePanelTab | null;
  onSelect: (tab: SidePanelTab) => void;
  badges?: Partial<Record<SidePanelTab, SidePanelBadge>>;
}

export function SidePanelTabButtons({
  tabs,
  active,
  onSelect,
  badges = {},
}: SidePanelTabProps & {
  tabs: readonly (typeof APP_SIDE_PANEL_TABS)[number][];
}) {
  return tabs.map(({ tab, label, icon: Icon }) => {
    const badge = badges[tab];
    const shown = badge && badge.count > 0 ? badge : null;
    const content = shown?.label ?? label;
    return (
      <Tooltip key={tab} content={content} side="bottom">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={content}
          aria-pressed={active === tab}
          data-testid={`side-panel-tab-${tab}`}
          className={cn(
            "relative h-8 w-8 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground [&_svg]:size-4",
            active === tab && "bg-muted text-foreground",
          )}
          onClick={() => onSelect(tab)}
        >
          <Icon size={16} />
          {shown && (
            <Badge
              data-testid={`side-panel-badge-${tab}`}
              className={cn(
                "absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full border-0 px-1 text-[10px] font-bold text-white",
                shown.tone === "warning"
                  ? "bg-warning hover:bg-warning"
                  : shown.tone === "neutral"
                    ? "bg-muted-foreground hover:bg-muted-foreground"
                    : "bg-accent hover:bg-accent",
              )}
            >
              {shown.count > 9 ? "9+" : shown.count}
            </Badge>
          )}
        </Button>
      </Tooltip>
    );
  });
}

export function appSidePanelTabs(
  hidden: ReadonlySet<SidePanelTab>,
  withArtifacts = false,
) {
  return APP_SIDE_PANEL_TABS.filter(
    ({ tab }) =>
      (tab === "approvals" || (withArtifacts && tab === "artifacts")) &&
      !hidden.has(tab),
  );
}
