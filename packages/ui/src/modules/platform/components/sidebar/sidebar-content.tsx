import { cn } from "@/lib/utils";

import { SidebarAgents } from "../../../agents/components/sidebar-agents.js";
import { SidebarSharedAgents } from "../../../agents/components/sidebar-shared-agents.js";
import { GettingStartedNavItem } from "../../../getting-started/components/getting-started-nav-item.js";
import { NavTree } from "../../../nav-tree/components/nav-tree.js";
import { NavTreeScrollBox } from "../../../nav-tree/components/nav-tree-scroll-box.js";
import { NavTreeShared } from "../../../nav-tree/components/nav-tree-shared.js";
import { useNavTreeEnabled } from "../../../nav-tree/hooks/use-nav-tree-enabled.js";
import { SidebarSessions } from "../../../sessions/components/sidebar-sessions.js";
import {
  type SidebarDestination,
  useSidebarDestinations,
} from "../../hooks/use-sidebar-destinations.js";
import { SidebarNavItem } from "./sidebar-nav-item.js";

export function SidebarContent({
  stickyHeaderClassName,
  onNavigate,
  inDrawer,
}: {
  stickyHeaderClassName: string;
  onNavigate?: () => void;
  inDrawer?: boolean;
}) {
  const { primary, secondary } = useSidebarDestinations();
  const navTree = useNavTreeEnabled();
  const item = (destination: SidebarDestination) => (
    <SidebarNavItem
      key={destination.label}
      {...destination}
      navigate={() => {
        destination.navigate();
        onNavigate?.();
      }}
      expanded
    />
  );

  const sticky = cn(stickyHeaderClassName, "-mx-2 pr-3 pl-5");

  return (
    <>
      <div className="mt-px flex flex-col gap-px">{primary.map(item)}</div>
      {navTree ? (
        <NavTreeScrollBox className="relative min-h-0 flex-1 overflow-y-auto pb-4">
          <NavTree stickyHeaderClassName={sticky} onNavigate={onNavigate} />
          <NavTreeShared
            stickyHeaderClassName={sticky}
            onNavigate={onNavigate}
          />
        </NavTreeScrollBox>
      ) : (
        <div
          className="relative -mx-2 mt-3 min-h-0 flex-1 overflow-y-auto px-2 pb-4"
          data-testid="sidebar-sections"
        >
          <div data-testid="sidebar-agents-section">
            <SidebarAgents
              stickyHeaderClassName={sticky}
              onNavigate={onNavigate}
            />
          </div>
          <SidebarSharedAgents
            stickyHeaderClassName={sticky}
            onNavigate={onNavigate}
          />
          <div className="mt-6" data-testid="sidebar-sessions-section">
            <SidebarSessions
              stickyHeaderClassName={sticky}
              onNavigate={onNavigate}
            />
          </div>
        </div>
      )}
      <div className="mb-2 flex flex-col gap-px">
        <GettingStartedNavItem
          expanded
          inDrawer={inDrawer}
          onNavigate={onNavigate}
        />
        {secondary.map(item)}
      </div>
    </>
  );
}
