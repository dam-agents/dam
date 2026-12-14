import type { FlowStore } from "./bind-flow-store.js";

export interface SlackPendingBind {
  slackChannelId: string;
  teamId: string;
  slackUserId: string;
  keycloakSub: string;
  channelTitle?: string;
  /* UNIT_BOUNDARY_DESCRIPTION: minted by a DM's "Get started": the page binds
   * the person's assistant, which greets them there. */
  onboard?: boolean;
  createdAt: number;
}

export type SlackBindFlowStore = FlowStore<SlackPendingBind>;
