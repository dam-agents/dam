import { ChannelType, type SlackChannel } from "api-server-api";

export const SLACK_NAME_RETRY_MS = 3_000;

export const SLACK_NAME_WAIT_MS = 30_000;

type Channel = Pick<
  SlackChannel,
  "type" | "slackChannelId" | "teamId" | "label"
>;
type AgentChannels = { id: string; channels: readonly Channel[] };

function channelKey(agentId: string, channel: Channel): string {
  return `${agentId}/${channel.teamId ?? ""}/${channel.slackChannelId}`;
}

function lacksName(channel: Channel): boolean {
  return channel.type === ChannelType.Slack && !channel.label;
}

/* UNIT_BOUNDARY_DESCRIPTION: the agent list sends a Slack channel without its
 * label when Slack did not answer `conversations.info` within the api-server's
 * budget; the lookup goes on and fills the api-server's label cache, which
 * forgets a name five minutes after it learned it. So a refetch keeps the name
 * the list held before for a channel that came back without one, and while a
 * channel still has no name the list is read again every few seconds, for at
 * most `SLACK_NAME_WAIT_MS` after the first read that missed one. */
export function keepSlackChannelNames<A extends AgentChannels>(
  previous: readonly AgentChannels[] | undefined,
  next: A[],
): A[] {
  const known = new Map<string, NonNullable<Channel["label"]>>();
  for (const agent of previous ?? [])
    for (const channel of agent.channels)
      if (channel.label)
        known.set(channelKey(agent.id, channel), channel.label);
  if (known.size === 0) return next;
  return next.map((agent) =>
    agent.channels.some(lacksName)
      ? {
          ...agent,
          channels: agent.channels.map((channel) => {
            const label = lacksName(channel)
              ? known.get(channelKey(agent.id, channel))
              : undefined;
            return label ? { ...channel, label } : channel;
          }),
        }
      : agent,
  );
}

export function slackNamesMissingSince(
  previousSince: number | undefined,
  agents: readonly Pick<AgentChannels, "channels">[],
  now: number,
): number | undefined {
  if (!agents.some((agent) => agent.channels.some(lacksName))) return undefined;
  return previousSince ?? now;
}

export function slackNameRetryMs(
  missingSince: number | undefined,
  now: number,
): number | false {
  return missingSince !== undefined && now - missingSince < SLACK_NAME_WAIT_MS
    ? SLACK_NAME_RETRY_MS
    : false;
}
