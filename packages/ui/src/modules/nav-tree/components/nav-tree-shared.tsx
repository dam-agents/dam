import type { SessionView } from "api-server-api";
import { Fragment, useState } from "react";

import { SectionLabel } from "@/components/ui/section-label";
import { cn } from "@/lib/utils";

import type { AgentView } from "../../../types.js";
import { useSidebarSharedAgents } from "../../agents/hooks/use-sidebar-agents.js";
import { nestSubAgents } from "../../agents/lib/sub-agents.js";
import { RenameSessionDialog } from "../../sessions/components/rename-session-dialog.js";
import { useStoppedAgents } from "../../spend/hooks/use-stopped-agents.js";
import { useSharedUnfold } from "../hooks/use-shared-unfold.js";
import { TREE_LINE } from "./nav-tree-columns.js";
import { NavTreeSharedGroup } from "./nav-tree-shared-group.js";
import { NavTreeSubAgents } from "./nav-tree-sub-agents.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the tree's Shared with me section, shown in place
 * of today's one while the `nav-tree` Internal Feature is on: one group for
 * each Agent shared with the person, sorted by name, since the owner's manual
 * order is the owner's, with the groups of an Agent's sub-agents one level in
 * under its own. It is hidden while nothing is shared.
 */
export function NavTreeShared({
  stickyHeaderClassName,
  onNavigate,
}: {
  stickyHeaderClassName: string;
  onNavigate?: () => void;
}) {
  const { shared } = useSidebarSharedAgents();
  const stopped = useStoppedAgents();
  const unfold = useSharedUnfold();
  const [renaming, setRenaming] = useState<{
    agentId: string;
    session: SessionView;
  } | null>(null);

  if (shared.length === 0) return null;

  const group = (agent: AgentView, level: string | null) => (
    <NavTreeSharedGroup
      key={agent.id}
      agent={agent}
      level={level}
      unfolded={unfold.isUnfolded(agent.id)}
      onUnfoldChange={(open) => unfold.setUnfolded(agent.id, open)}
      stopped={stopped.get(agent.id) ?? null}
      stickyHeaderClassName={stickyHeaderClassName}
      onRename={(agentId, session) => setRenaming({ agentId, session })}
      onNavigate={onNavigate}
    />
  );

  return (
    <section
      aria-label="Shared with me"
      className="mt-6"
      data-testid="nav-tree-shared"
    >
      <div className={cn(TREE_LINE, "mb-1 pt-3 pb-1")}>
        <SectionLabel>Shared with me</SectionLabel>
      </div>
      {nestSubAgents(shared).map(({ agent, subAgents }) => (
        <Fragment key={agent.id}>
          {group(agent, null)}
          <NavTreeSubAgents parent={agent}>
            {subAgents.map((sub) => group(sub, agent.id))}
          </NavTreeSubAgents>
        </Fragment>
      ))}
      {renaming && (
        <RenameSessionDialog
          agentId={renaming.agentId}
          session={renaming.session}
          onClose={() => setRenaming(null)}
        />
      )}
    </section>
  );
}
