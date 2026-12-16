import { Gift, Locked } from "@carbon/icons-react";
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
import { AgentAvatar, avatarMood } from "./avatar/agent-avatar.js";
import {
  agentFailures,
  ContributionFailuresBadge,
} from "./contribution-failures-badge.js";
import { GatewayFailureBadge } from "./gateway-failure-badge.js";
import { RestrictedAgentBadge } from "./restricted-agent-badge.js";
import { UnsupportedContributionsBadge } from "./unsupported-contributions-badge.js";
import { UsagePairs } from "./usage-pairs.js";

const SECOND_LINE_ITEM =
  "rounded-none border-0 bg-transparent p-0 text-sm tracking-normal text-muted-foreground dark:text-muted-foreground";

interface Props {
  agent: AgentView;
  display: AgentDisplay;
  usage: AgentUsage | null;
  working?: boolean;
  title?: ReactNode;
  nameTags?: ReactNode;
  chips?: ReactNode;
  inButton?: boolean;
}

// UNIT_BOUNDARY_DESCRIPTION: an agent as every list shows it — its avatar, its name with its kind, its Restricted mark and its problems, a second line of its status, starter kit and usage, and its channels — so an agent reads the same on Home and in a picker. `title` replaces the plain name, `nameTags` adds tags that act on the agent, and `chips` adds chips after the channels. A card that is one button (`inButton`) holds phrasing content alone and nothing focusable, so its boxes are spans and its usage is plain text.
export function AgentSummary({
  agent,
  display,
  usage,
  working,
  title,
  nameTags,
  chips,
  inButton = false,
}: Props) {
  const kindBadge = agentKindBadge(agent);
  const kitBadge = starterKitBadge(agent);
  const keptWork = useKeptWorkCount(agent.id);
  const statusNote = agent.overBudgetMessage ?? undefined;
  const Box = inButton ? "span" : "div";
  return (
    <>
      <AgentAvatar
        name={agent.name}
        avatar={agent.avatar}
        size={64}
        mood={avatarMood(display.state, agent)}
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
          {agent.restricted &&
            (inButton ? (
              <Badge
                variant="muted"
                className="shrink-0 gap-1"
                data-testid="restricted-agent-badge"
              >
                <Locked size={12} aria-hidden />
                Restricted
              </Badge>
            ) : (
              <RestrictedAgentBadge />
            ))}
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
      </Box>
    </>
  );
}
