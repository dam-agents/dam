import { Activity, Bot } from "@carbon/icons-react";

import { ResizeHandle } from "@/components/resize-handle";
import { cn } from "@/lib/utils";

import { SidebarAgents } from "../../../agents/components/sidebar-agents.js";
import { SidebarSharedAgents } from "../../../agents/components/sidebar-shared-agents.js";
import { GettingStartedNavItem } from "../../../getting-started/components/getting-started-nav-item.js";
import { useActivitySessions } from "../../../home/hooks/use-activity-sessions.js";
import { NavTree } from "../../../nav-tree/components/nav-tree.js";
import { NavTreeShared } from "../../../nav-tree/components/nav-tree-shared.js";
import { useNavTreeEnabled } from "../../../nav-tree/hooks/use-nav-tree-enabled.js";
import { useTreeHasAlerts } from "../../../nav-tree/hooks/use-tree-has-alerts.js";
import { SidebarSessions } from "../../../sessions/components/sidebar-sessions.js";
import { useSidebarDestinations } from "../../hooks/use-sidebar-destinations.js";
import { useSidebarExpanded } from "../../hooks/use-sidebar-expanded.js";
import { useSidebarWidth } from "../../hooks/use-sidebar-layout.js";
import { SIDEBAR_COLLAPSED_W } from "../../lib/sidebar-layout.js";
import { SidebarContent } from "./sidebar-content.js";
import { SidebarFlyout } from "./sidebar-flyout.js";
import { SidebarHeader } from "./sidebar-header.js";
import { SidebarNavItem } from "./sidebar-nav-item.js";

export function Sidebar() {
  const { expanded, toggle } = useSidebarExpanded();
  const { home } = useSidebarDestinations();
  const { width, resizing, resize, endResize } = useSidebarWidth();

  return (
    <nav
      className={cn(
        "hidden md:flex flex-col h-full px-2 bg-card border-r border-border shrink-0 relative",
        !resizing && "transition-[width]",
      )}
      style={{ width: expanded ? width : SIDEBAR_COLLAPSED_W }}
      data-testid="app-sidebar"
    >
      <SidebarHeader
        expanded={expanded}
        onToggle={toggle}
        onHome={home.navigate}
      />
      {expanded ? (
        <SidebarContent stickyHeaderClassName="bg-card" />
      ) : (
        <CollapsedRail />
      )}
      {expanded && (
        <div
          className="absolute inset-y-0 -right-1 hidden w-1 md:flex"
          data-testid="app-sidebar-resize"
        >
          <ResizeHandle
            side="left"
            label="Resize sidebar"
            value={width}
            onResize={resize}
            onDragEnd={endResize}
          />
        </div>
      )}
    </nav>
  );
}

function CollapsedRail() {
  const { primary, secondary } = useSidebarDestinations();
  const navTree = useNavTreeEnabled();

  return (
    <>
      <div className="mt-px flex flex-col gap-px">
        {primary.map((destination) => (
          <SidebarNavItem
            key={destination.label}
            {...destination}
            expanded={false}
          />
        ))}
      </div>
      <div className="mt-4 flex flex-col gap-px">
        {navTree ? <TreeFlyout /> : <ListFlyouts />}
      </div>
      <div className="flex-1" />
      <div className="mb-2 flex flex-col gap-px">
        <GettingStartedNavItem expanded={false} />
        {secondary.map((destination) => (
          <SidebarNavItem
            key={destination.label}
            {...destination}
            expanded={false}
          />
        ))}
      </div>
    </>
  );
}

function TreeFlyout() {
  const hasAlerts = useTreeHasAlerts();
  return (
    <SidebarFlyout label="Agents" icon={Bot} badge={hasAlerts}>
      {(close) => (
        <>
          <NavTree stickyHeaderClassName="bg-popover" onNavigate={close} />
          <NavTreeShared
            stickyHeaderClassName="bg-popover"
            onNavigate={close}
          />
        </>
      )}
    </SidebarFlyout>
  );
}

function ListFlyouts() {
  const hasUnread = useActivitySessions().items.some((item) => item.unread);
  return (
    <>
      <SidebarFlyout label="Agents" icon={Bot}>
        {(close) => (
          <>
            <SidebarAgents
              stickyHeaderClassName="bg-popover"
              onNavigate={close}
            />
            <SidebarSharedAgents
              stickyHeaderClassName="bg-popover"
              onNavigate={close}
            />
          </>
        )}
      </SidebarFlyout>
      <SidebarFlyout label="Sessions" icon={Activity} badge={hasUnread}>
        {(close) => (
          <SidebarSessions
            stickyHeaderClassName="bg-popover"
            onNavigate={close}
          />
        )}
      </SidebarFlyout>
    </>
  );
}
