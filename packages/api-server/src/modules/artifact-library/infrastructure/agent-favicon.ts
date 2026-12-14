import { avatarCharacter, avatarSvg } from "api-server-api/avatar/svg";
import { formatError } from "../../../core/format-error.js";
import { getLogger } from "../../../core/logger.js";

export type AgentFavicon = (
  agentId: string,
  owner: string,
) => Promise<string | null>;

export interface FaviconAgent {
  name: string;
  owner?: string;
  spec: { avatar?: string };
}

const svgDataUri = (svg: string) =>
  `data:image/svg+xml,${encodeURIComponent(svg)}`;

export function createAgentFavicon(deps: {
  getAgent: (id: string, owner: string) => Promise<FaviconAgent | null>;
}): AgentFavicon {
  return async (agentId, owner) => {
    try {
      const agent = await deps.getAgent(agentId, owner);
      if (!agent) return null;
      return svgDataUri(
        avatarSvg(
          avatarCharacter(agent.spec.avatar, agent.owner ?? owner, agent.name),
        ),
      );
    } catch (err) {
      getLogger().warn(
        { agentId, err: formatError(err) },
        "share.agent_favicon_failed: falling back to the brand icon",
      );
      return null;
    }
  };
}
