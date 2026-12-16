import { Spinner } from "@/components/ui/spinner";

import { getBrand } from "../../../brand.js";
import type { BindPickerCopy } from "../../agents/components/bind/agent-bind-picker.js";
import {
  readCallbackErrorFromSearch,
  readFlowIdFromSearch,
} from "../../agents/components/bind/bind-flow.js";
import { BindPage } from "../../agents/components/bind/bind-page.js";
import { ChannelBindView } from "../../agents/components/bind/channel-bind-view.js";
import { RESTRICTED_SLACK_ELSEWHERE } from "../../agents/lib/restricted-agent-copy.js";
import { isSlackDirectMessageId } from "../../sandboxes/lib/shared-channels.js";
import { useBindSlackChannel } from "../api/mutations.js";
import { useSlackBindFlow } from "../api/queries.js";
import { bindErrorCopy, callbackErrorCopy } from "../lib/bind-flow.js";
import { SlackBindSuccess } from "./slack-bind-success.js";
import { SlackOnboardView } from "./slack-onboard-view.js";

const flowId = readFlowIdFromSearch(window.location.search);
const callbackError = readCallbackErrorFromSearch(window.location.search);

export function SlackBindView() {
  const brandShort = getBrand().short;
  const bind = useBindSlackChannel();
  const flow = useSlackBindFlow(flowId);
  const picker = (
    <ChannelBindView
      messenger="slack"
      flowId={flowId}
      callbackError={callbackError}
      missingFlow={{
        title: "This page is opened from Slack",
        hint: `Run \`/${brandShort} bind\` in the channel to get a fresh link.`,
        terminal: true,
      }}
      flow={flow}
      bind={bind}
      bound={(agent, result, flow, postOnly) => ({
        agentId: agent.id,
        agentName: agent.name,
        slackChannelId: result.slackChannelId,
        channelTitle: flow?.name ?? result.channelTitle,
        postOnly,
      })}
      success={(bound) => <SlackBindSuccess {...bound} />}
      pickerCopy={pickerCopy}
      callbackCopy={(code) => callbackErrorCopy(code, brandShort)}
      errorCopy={(code) => bindErrorCopy(code, brandShort)}
    />
  );
  /* UNIT_BOUNDARY_DESCRIPTION: until the link is read, nothing on the page can bind: an onboarding link may bind at once, and a picker shown meanwhile would race it. */
  if (flowId && !callbackError && flow.isPending)
    return (
      <BindPage messenger="slack" title="Checking your link" narrow>
        <Spinner />
      </BindPage>
    );
  return flowId && flow.data?.onboard ? (
    <SlackOnboardView
      flowId={flowId}
      sameAccount={flow.data.sameAccount === true}
      picker={picker}
    />
  ) : (
    picker
  );
}

const SHARED_CONSENT =
  "Everyone in the channel will be able to use the agent. Turns run under the agent's own connected accounts and API tokens, and your acceptance of the Terms of Use covers every turn.";

const CHAT_CONSENT =
  "Turns run under the agent's own connected accounts and API tokens, and your acceptance of the Terms of Use covers every turn.";

function pickerCopy(
  flow:
    | {
        slackChannelId: string;
        name?: string;
        boundAgentIds?: string[];
      }
    | null
    | undefined,
): BindPickerCopy {
  const channelName = flow?.name;
  const channel = channelName ? `#${channelName}` : "this channel";
  const offersModes = !!flow && !isSlackDirectMessageId(flow.slackChannelId);
  return {
    messenger: "slack",
    title: channelName
      ? `Pick an agent for #${channelName}`
      : "Pick an agent for this channel",
    subtitle:
      "Choose which agent to add to this channel. You can add more agents to the same channel later.",
    emptySubtitle:
      "You don't own any agents yet. Create one to add it to this channel.",
    consent: offersModes ? CHAT_CONSENT : SHARED_CONSENT,
    action: "Add to channel",
    ...(offersModes
      ? {
          pickedAction: (agentName: string) => `Add ${agentName} to ${channel}`,
          modes: (agentName: string | null) => ({
            heading: `How ${agentName ?? "the agent"} works in ${channel}`,
            chat: {
              label: "Anyone can chat with it",
              description: `People in ${channel} can talk to ${agentName ?? "the agent"}.`,
            },
            postOnly: {
              label: "It only posts here",
              description: "Nobody can talk to it, and it reads nothing.",
            },
          }),
        }
      : {}),
    /* UNIT_BOUNDARY_DESCRIPTION: a DM with the app is its binder's own, and only the owner binds, so a Restricted Agent connects there as any agent; it is connected to no other conversation. */
    ...(!flow || !isSlackDirectMessageId(flow.slackChannelId)
      ? { restrictedUnavailable: RESTRICTED_SLACK_ELSEWHERE }
      : {}),
    alreadyHere: (agent) =>
      flow?.boundAgentIds?.includes(agent.id)
        ? `Already in ${isSlackDirectMessageId(flow.slackChannelId) ? "this DM" : channel}. Change how it works here in its settings, under Channels.`
        : null,
    audience: !flow
      ? { kind: "unknown-conversation" }
      : isSlackDirectMessageId(flow.slackChannelId)
        ? null
        : {
            kind: "slack-channel",
            name: channelName ? `#${channelName}` : null,
          },
  };
}
