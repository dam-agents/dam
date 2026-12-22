import { Filter } from "@carbon/icons-react";
import type { ReactNode } from "react";

import { SectionLabel } from "@/components/ui/section-label";
import { clickableProps } from "@/lib/clickable";
import { cn } from "@/lib/utils";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { useStartSession } from "../../sessions/hooks/use-start-session.js";
import { useAgentSessionFilters } from "../../sessions/lib/agent-session-filters.js";
import { shownSessionId } from "../../sessions/lib/shown-session.js";
import { useAutoWakeOnSidebarOpen } from "../hooks/use-auto-wake-on-sidebar-open.js";
import { useSidebarSharedAgents } from "../hooks/use-sidebar-agents.js";
import { holds } from "../lib/agent-permissions.js";
import { familyOf, nestSubAgents } from "../lib/sub-agents.js";
import { AgentAvatar, avatarMood } from "./avatar/agent-avatar.js";
import { RestrictedAgentIcon } from "./restricted-agent-icon.js";
import { SidebarAgentActions } from "./sidebar-agent-actions.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the sidebar's Shared with me section: the
 * Agents another person owns and named this person an Agent Editor of. In
 * All agents it sits below the person's own agents, so they always know
 * whose agent they are on, and is hidden while nothing is shared. A row the
 * person may use sessions on narrows the sidebar to that Agent and opens its
 * new chat, as an own Agent does; any other row opens the agent's settings.
 * A disabled Agent keeps its row, with the grey avatar Home gives one: a
 * click opens its disabled chat without narrowing the sidebar, since its
 * Sessions are on the stopped machine. In an agent view it shows the
 * selected Agent's family when that one is shared: its shared parent when it
 * is a sub-agent, else the Agent itself, with that one's shared sub-agents. A
 * sub-agent's row sits under its parent's, one level in, when the parent is
 * shared too.
 */
export function SidebarSharedAgents({
  stickyHeaderClassName,
  onNavigate,
}: {
  stickyHeaderClassName: string;
  onNavigate?: () => void;
}) {
  const { shared, openAgentId, sidebarAgent } = useSidebarSharedAgents();
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const setSidebarAgent = useStore((s) => s.setSidebarAgent);
  const selectAgent = useStore((s) => s.selectAgent);
  const sessionOpen = useStore((s) => s.view === "chat" && !!shownSessionId(s));
  const startSession = useStartSession();
  const agentFilters = useAgentSessionFilters();
  const navigate = (go: () => void) => () => {
    go();
    onNavigate?.();
  };

  const openFor = (agent: AgentView) => {
    if (!holds(agent.access, "sessions:manage"))
      return () => openAgentSettings(agent.id);
    if (agent.disabled) return () => selectAgent(agent.id);
    return () => {
      setSidebarAgent(agent.id);
      startSession(agent.id);
    };
  };
  const row = (agent: AgentView, subAgents: readonly AgentView[] = []) => {
    const narrows = holds(agent.access, "sessions:manage") && !agent.disabled;
    return (
      <SharedAgentRow
        key={agent.id}
        agent={agent}
        current={agent.id === openAgentId && !sessionOpen}
        selected={narrows && agent.id === sidebarAgent}
        filtered={narrows && agentFilters.has(agent.id)}
        onSelect={navigate(openFor(agent))}
        actions={<SidebarAgentActions agent={agent} onNavigate={onNavigate} />}
        subAgents={
          subAgents.length > 0 && (
            <ul
              aria-label={`Sub-agents of ${agent.name}`}
              className="mt-px flex flex-col gap-px pl-6"
              data-testid="sidebar-sub-agents"
            >
              {subAgents.map((sub) => row(sub))}
            </ul>
          )
        }
      />
    );
  };

  if (sidebarAgent !== null) {
    const family = familyOf(sidebarAgent, shared);
    return family.length > 0 ? (
      <ul className="flex flex-col gap-px" data-testid="sidebar-shared-agents">
        {nestSubAgents(family).map(({ agent, subAgents }) =>
          row(agent, subAgents),
        )}
      </ul>
    ) : null;
  }
  if (shared.length === 0) return null;

  return (
    <section
      aria-label="Shared with me"
      className="mt-6"
      data-testid="sidebar-shared-agents"
    >
      <div
        className={cn(
          "sticky top-0 z-raised mb-1.5 flex items-center pt-3 pr-1 pb-1 pl-3",
          stickyHeaderClassName,
        )}
      >
        <SectionLabel>Shared with me</SectionLabel>
      </div>
      <ul className="flex flex-col gap-px">
        {nestSubAgents(shared).map(({ agent, subAgents }) =>
          row(agent, subAgents),
        )}
      </ul>
    </section>
  );
}

const ACTIONS_PADDING =
  "group-hover/agent:pr-[34px] group-focus-within/agent:pr-[34px] group-has-[[data-state=open]]/agent:pr-[34px]";

function SharedAgentRow({
  agent,
  current,
  selected = false,
  filtered = false,
  onSelect,
  actions,
  subAgents,
}: {
  agent: AgentView;
  current: boolean;
  selected?: boolean;
  filtered?: boolean;
  onSelect: () => void;
  actions: ReactNode;
  subAgents?: ReactNode;
}) {
  useAutoWakeOnSidebarOpen(agent, selected);
  return (
    <li data-testid="sidebar-shared-agent" data-agent-id={agent.id}>
      <div
        className={cn(
          "group/agent relative flex items-center rounded-lg transition-colors",
          current || selected ? "bg-muted" : "hover:bg-muted",
        )}
      >
        <div
          {...clickableProps(onSelect)}
          aria-current={current ? "page" : undefined}
          data-testid="sidebar-shared-agent-row"
          className={cn(
            "flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg pr-2 pl-3 text-left select-none",
            ACTIONS_PADDING,
            selected
              ? "text-foreground"
              : "text-foreground/90 hover:text-foreground",
          )}
        >
          <AgentAvatar
            name={agent.name}
            avatar={agent.avatar}
            mood={avatarMood(undefined, agent)}
            size={24}
            className="shrink-0"
          />
          <span
            title={agent.name}
            className="min-w-0 flex-1 truncate text-sm font-medium"
          >
            {agent.name}
            {agent.disabled && <span className="sr-only"> (disabled)</span>}
          </span>
          {agent.restricted && <RestrictedAgentIcon />}
          {filtered && (
            <span
              data-testid="sidebar-agent-filtered"
              title="Sessions filtered"
              className={cn(
                "flex size-4 shrink-0 items-center justify-center text-primary",
                !selected &&
                  "group-hover/agent:hidden group-focus-within/agent:hidden group-has-[[data-state=open]]/agent:hidden",
              )}
            >
              <Filter size={12} aria-hidden />
              <span className="sr-only">(sessions filtered)</span>
            </span>
          )}
        </div>
        <div className="pointer-events-none absolute right-1 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within/agent:pointer-events-auto group-focus-within/agent:opacity-100 group-hover/agent:pointer-events-auto group-hover/agent:opacity-100 group-has-[[data-state=open]]/agent:pointer-events-auto group-has-[[data-state=open]]/agent:opacity-100">
          {actions}
        </div>
      </div>
      {subAgents}
    </li>
  );
}
