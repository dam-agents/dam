import { isStartRefusal } from "api-server-api";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { useStore } from "../../../store.js";
import { useOpenSession } from "../../sessions/hooks/use-open-session.js";
import { useAgent } from "../api/queries.js";
import { useResolvedAgentDisplay } from "../hooks/use-resolved-agent-display.js";
import type { AgentLink } from "../lib/agent-link.js";
import { badgeLabel } from "../lib/state-label.js";
import { statusTone } from "../lib/status-tone.js";
import { AgentAvatar, avatarMood } from "./avatar/agent-avatar.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Agent Card, an Agent a reply links to as
 * the chat shows it: its avatar, its name and its state, read from the
 * Agents the viewer lists, and "Sub-agent" before the state when its stored
 * parent is the Agent of this chat. The whole card opens that Agent's chat,
 * on the linked session when the link names one. An Agent the viewer does
 * not list shows as the link's own text, which goes nowhere. It sits inside
 * a paragraph, so it is built from spans.
 */
export function AgentLinkCard({
  link,
  children,
}: {
  link: AgentLink;
  children?: ReactNode;
}) {
  const agent = useAgent(link.agentId);
  const display = useResolvedAgentDisplay(agent);
  const chatAgentId = useStore((s) => s.selectedAgent);
  const selectAgent = useStore((s) => s.selectAgent);
  const openSession = useOpenSession();

  if (!agent || !display) return <span>{children}</span>;

  const subAgent = chatAgentId !== null && agent.parentId === chatAgentId;
  const open = () =>
    link.sessionId === null
      ? selectAgent(agent.id)
      : openSession(agent.id, link.sessionId);

  return (
    <span
      data-testid="agent-link-card"
      className="not-prose my-2 flex w-full rounded-lg border border-border bg-card transition-colors hover:bg-muted focus-within:bg-muted"
    >
      <button
        type="button"
        onClick={open}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2.5 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        <AgentAvatar
          name={agent.name}
          avatar={agent.avatar}
          size={32}
          mood={avatarMood(display.state, agent)}
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="w-full truncate text-sm font-medium text-foreground">
            {agent.name}
          </span>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {subAgent && (
              <>
                <span>Sub-agent</span>
                <span aria-hidden>·</span>
              </>
            )}
            <span
              data-testid="agent-link-state"
              className={cn(statusTone(display.state, undefined, 0))}
            >
              {badgeLabel(
                display.state,
                isStartRefusal(agent.podTerminationCode),
              )}
            </span>
          </span>
        </span>
      </button>
    </span>
  );
}
