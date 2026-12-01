import { Gift } from "@carbon/icons-react";
import { isStartRefusal } from "api-server-api";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

import { StatusBadge } from "../../../components/status-indicator.js";
import type { AgentView } from "../../../types.js";
import { AgentChannelChips } from "../../sandboxes/components/channels/agent-channel-chips.js";
import { useKeptWorkCount } from "../../sessions/api/background-work.js";
import { OnboardingTag } from "../../starter-kits/components/onboarding-tag.js";
import { statusTone } from "../lib/status-tone.js";
import { agentKindBadge, starterKitBadge } from "../utils/agent-kind.js";
import type { AgentDisplay } from "../utils/agent-resolver.js";
import type { AgentUsage } from "../utils/sandbox-subtitle.js";
import { AgentAvatar } from "./avatar/agent-avatar.js";
import {
  agentFailures,
  ContributionFailuresBadge,
} from "./contribution-failures-badge.js";
import { GatewayFailureBadge } from "./gateway-failure-badge.js";
import { UnsupportedContributionsBadge } from "./unsupported-contributions-badge.js";
import { UsagePairs } from "./usage-pairs.js";

const SECOND_LINE_ITEM =
  "rounded-none border-0 bg-transparent p-0 text-sm tracking-normal text-muted-foreground dark:text-muted-foreground";

interface Props {
  agent: AgentView;
  display: AgentDisplay;
  usage: AgentUsage | null;
  working?: boolean;
  /** The name as the card shows it; the plain name when omitted. */
  title?: ReactNode;
  /** Tags after the agent's kind that act on the agent, which only a card with no action of its own carries. */
  nameTags?: ReactNode;
  /** Chips after the agent's channels. */
  chips?: ReactNode;
  /** A card that is one button inside holds nothing focusable of its own. */
  inButton?: boolean;
  children?: ReactNode;
}

// UNIT_BOUNDARY_DESCRIPTION: an agent as every list shows it — its avatar, its name with its kind and problems, a second line of its status, starter kit and usage, and its channels — so an agent reads the same on Home and in a picker.
export function AgentSummary({
  agent,
  display,
  usage,
  working,
  title,
  nameTags,
  chips,
  inButton = false,
  children,
}: Props) {
  const kindBadge = agentKindBadge(agent);
  const kitBadge = starterKitBadge(agent);
  const keptWork = useKeptWorkCount(agent.id);
  const statusNote = agent.overBudgetMessage ?? undefined;
  // A button holds phrasing content alone.
  const Box = inButton ? "span" : "div";
  return (
    <>
      <AgentAvatar
        name={agent.name}
        avatar={agent.avatar}
        size={64}
        className="mr-1 self-start"
      />
      <Box className="block min-w-0 flex-1">
        <Box className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
          {title ?? (
            <span className="w-full min-w-0 truncate text-base font-medium text-foreground md:w-auto">
              {agent.name}
            </span>
          )}
          {kindBadge && (
            <Badge variant={kindBadge.variant} className="shrink-0">
              {kindBadge.label}
            </Badge>
          )}
          {nameTags}
          <ContributionFailuresBadge failures={agentFailures(agent)} />
          <GatewayFailureBadge agent={agent} />
          <UnsupportedContributionsBadge agent={agent} />
        </Box>
        <Box className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground [&>*+*]:before:mr-1.5 [&>*+*]:before:content-['·'_/_'']">
          <span
            title={statusNote}
            {...(statusNote && !inButton
              ? {
                  tabIndex: 0,
                  role: "note",
                  "aria-label": statusNote,
                }
              : {})}
          >
            <StatusBadge
              state={display.state}
              working={working}
              keptWork={keptWork}
              refused={isStartRefusal(agent.podTerminationCode)}
              className={cn(
                SECOND_LINE_ITEM,
                statusTone(display.state, working, keptWork),
              )}
            />
          </span>
          <OnboardingTag agent={agent} className={SECOND_LINE_ITEM} />
          {kitBadge && (
            <span
              className="flex min-w-0 items-center gap-1"
              title={kitBadge.title}
              aria-label={`From the ${kitBadge.label} starter kit`}
            >
              <Gift size={14} className="shrink-0" aria-hidden />
              <span className="truncate">{kitBadge.label}</span>
            </span>
          )}
          {usage && <UsagePairs usage={usage} plain={inButton} />}
        </Box>
        <AgentChannelChips agent={agent} className="mt-2">
          {chips}
        </AgentChannelChips>
        {children}
      </Box>
    </>
  );
}
