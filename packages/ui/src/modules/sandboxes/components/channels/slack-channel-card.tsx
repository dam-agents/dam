import { Add } from "@carbon/icons-react";
import { useState } from "react";

import { SlackChannelExplainer } from "@/components/channel-connection-explainer";
import { Badge } from "@/components/ui/badge";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { AddRow, ListSection } from "@/components/ui/list-section";

import { getBrand } from "../../../../brand.js";
import { useStore } from "../../../../store.js";
import type { AgentView } from "../../../../types.js";
import { useDisconnectSlack } from "../../../agents/api/mutations.js";
import { RestrictedSlackNotice } from "../../../agents/components/restricted-slack-notice.js";
import { ConnectionIcon } from "../../../connections/components/connection-icon.js";
import type { SlackChannelBinding } from "../../lib/slack-channels.js";
import {
  findSlackChannels,
  isSlackConversationGone,
  slackChannelLabel,
} from "../../lib/slack-channels.js";
import { ChannelProfileLine } from "./channel-profile-line.js";
import { ChannelRow } from "./channel-row.js";
import { SlackChannelModal } from "./slack-channel-modal.js";
import { SlackLoopGuardNotice } from "./slack-loop-guard-notice.js";
import { WhisperCard } from "./whisper-card.js";

type ModalTarget = SlackChannelBinding | "new" | null;

export function SlackChannelCard({
  agent,
  withWhisper = false,
  readOnly = false,
}: {
  agent: AgentView | undefined;
  withWhisper?: boolean;
  readOnly?: boolean;
}) {
  const slackChannels = findSlackChannels(agent);
  const [modalTarget, setModalTarget] = useState<ModalTarget>(null);
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const restricted = agent?.restricted === true;
  /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent is connected only to its owner's own DM, which is made from that DM in Slack, so its card adds no channel and says where it is reached. */
  const canAdd = !readOnly && !restricted;

  return (
    <>
      {restricted && agent && (
        <RestrictedSlackNotice
          agentName={agent.name}
          howToTalk
          className="mb-3"
        />
      )}
      <ListSection
        label={
          <span className="flex items-center gap-2">
            <ConnectionIcon iconSlug="slack" alt="" size={14} />
            {restricted ? "Slack DM" : "Slack channels"}
            <SlackChannelExplainer
              onGoToConnections={
                agent
                  ? () => openAgentSettings(agent.id, "connections")
                  : undefined
              }
            />
          </span>
        }
        onNew={canAdd ? () => setModalTarget("new") : undefined}
        newDisabled={!agent}
        newTestId="slack-connect"
        newLabel="Add Slack channel"
        addInHeader={withWhisper}
        isEmpty={!agent || slackChannels.length === 0}
        empty={
          restricted
            ? "Not in Slack yet. Connect it from your own DM with the app, as above."
            : "No channels connected yet. Mentions of the bot in a connected channel drive this agent."
        }
        addRow={
          canAdd && (
            <AddRow
              onClick={() => setModalTarget("new")}
              testId="slack-connect"
            >
              <Add size={16} className="shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-md font-medium text-foreground">
                  Add Slack channel
                </p>
                <p className="truncate text-sm text-muted-foreground">
                  Mentions of the bot in a connected channel drive this agent.
                </p>
              </div>
            </AddRow>
          )
        }
      >
        {/* UNIT_BOUNDARY_DESCRIPTION: in a panel the whisper switch is one row of the Slack card, since a whisper is a way into this agent's Slack conversations, not a messenger of its own. */}
        {withWhisper && agent && (
          <div className="px-4 py-3">
            <WhisperCard agent={agent} />
          </div>
        )}
        {agent &&
          slackChannels.map((channel) => (
            <SlackChannelRow
              key={channel.slackChannelId}
              agentId={agent.id}
              channel={channel}
              readOnly={readOnly}
              onEdit={() => setModalTarget(channel)}
            />
          ))}
      </ListSection>
      {modalTarget && agent && (
        <SlackChannelModal
          agent={agent}
          channel={modalTarget === "new" ? undefined : modalTarget}
          onClose={() => setModalTarget(null)}
        />
      )}
    </>
  );
}

function SlackChannelRow({
  agentId,
  channel,
  readOnly,
  onEdit,
}: {
  agentId: string;
  channel: SlackChannelBinding;
  readOnly: boolean;
  onEdit: () => void;
}) {
  const showConfirm = useStore((s) => s.showConfirm);
  const disconnectSlack = useDisconnectSlack();

  const brandShort = getBrand().short;
  const label = slackChannelLabel(channel);

  const handleDisconnect = async () => {
    if (
      await showConfirm(
        <p>
          Mentions in <strong>{label}</strong> will stop reaching this agent.
          {channel.default ? (
            <>
              {" "}
              It is that channel&apos;s default agent, so mentions with no agent
              name will reach no one until an agent&apos;s owner runs{" "}
              <code>/{brandShort} default &lt;agent&gt;</code> in Slack.
            </>
          ) : null}
        </p>,
        "Disconnect Slack channel?",
        { kind: "destructive", confirmLabel: "Disconnect" },
      )
    )
      disconnectSlack.mutate({
        id: agentId,
        slackChannelId: channel.slackChannelId,
      });
  };

  return (
    <div>
      <ChannelRow
        title={label}
        badge={
          channel.default && (
            <Badge variant="muted" className="shrink-0">
              Default
            </Badge>
          )
        }
        subtitle={
          isSlackConversationGone(channel)
            ? "No longer available in Slack. Disconnect to remove it."
            : channel.postOnly
              ? "Post only · nobody here can talk to the agent"
              : `${channel.ambient ? "Ambient on" : "Ambient off"}${
                  channel.history ? " · Channel history on" : ""
                }`
        }
        actionsLabel={`Slack channel ${label} actions`}
        menuTestId="slack-channel-menu"
        actions={
          !readOnly && (
            <>
              <DropdownMenuItem onSelect={onEdit}>Edit</DropdownMenuItem>
              <DropdownMenuItem
                tone="danger"
                disabled={disconnectSlack.isPending}
                onSelect={() => void handleDisconnect()}
              >
                Disconnect
              </DropdownMenuItem>
            </>
          )
        }
      />
      <ChannelProfileLine
        agentId={agentId}
        channel={{ type: "slack", slackChannelId: channel.slackChannelId }}
        slots={{
          profileId: channel.profileId ?? null,
          pair: channel.pair ?? null,
          platformSubagentProfileId: channel.platformSubagentProfileId ?? null,
          platformSubagentSettings: channel.platformSubagentSettings ?? null,
        }}
        readOnly={readOnly}
      />
      {channel.loopGuard && <SlackLoopGuardNotice drops={channel.loopGuard} />}
    </div>
  );
}
