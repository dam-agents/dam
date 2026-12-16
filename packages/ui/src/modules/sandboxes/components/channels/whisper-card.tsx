import { getBrand } from "../../../../brand.js";
import type { AgentView } from "../../../../types.js";
import { useSetWhisper } from "../../../agents/api/mutations.js";
import { holds } from "../../../agents/lib/agent-permissions.js";
import { RESTRICTED_WHISPERS } from "../../../agents/lib/restricted-agent-copy.js";
import { ChannelSwitchCard } from "./channel-switch-card.js";

export function WhisperCard({ agent }: { agent: AgentView }) {
  const update = useSetWhisper();
  /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent takes no whispers, so its switch stays off and says why. */
  if (agent.restricted)
    return (
      <ChannelSwitchCard
        label="Whispers"
        checked={false}
        disabled
        onChange={() => {}}
      >
        {RESTRICTED_WHISPERS}
      </ChannelSwitchCard>
    );
  const checked =
    (update.isPending ? update.variables.whisper : undefined) ?? agent.whisper;
  return (
    <ChannelSwitchCard
      label="Whispers"
      checked={checked}
      onChange={(whisper) => update.mutate({ id: agent.id, whisper })}
      disabled={update.isPending || !holds(agent.access, "channels:manage")}
    >
      Anyone in a Slack channel this agent is in can talk to it privately with{" "}
      <code>/{getBrand().short} whisper</code>. Nobody else there sees it, so
      someone could ask the agent to change its instructions, memory or settings
      without the others knowing. You can still read every whisper in the
      agent&apos;s sessions.
    </ChannelSwitchCard>
  );
}
