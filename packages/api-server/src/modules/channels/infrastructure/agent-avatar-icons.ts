import type { AvatarCharacter } from "api-server-api/avatar/svg";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Slack shows a message's icon_url by fetching it
 * from the public internet, and it takes no inline image data. An install often
 * has no public URL of its own, so each character is a PNG committed next to
 * this file, and the URL names it on the main branch of the public repository.
 * Moving or renaming the PNGs breaks the icons of every release already out.
 */
export const agentIconUrl = (character: AvatarCharacter): string =>
  `https://raw.githubusercontent.com/dam-agents/dam/main/packages/api-server/src/modules/channels/infrastructure/agent-icons/${character}.png`;
