import type { SlackChannelChoice } from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: the outcome of reading the channels a Slack Account's owner can pick a channel limit from. A failure is an outcome with a short reason the owner can read, never a throw, so the service decides what the person sees. */
export type SlackChannelListOutcome =
  | {
      readonly ok: true;
      readonly channels: readonly SlackChannelChoice[];
      readonly truncated?: true;
    }
  | { readonly ok: false; readonly reason: string };

/* UNIT_BOUNDARY_DESCRIPTION: reads the channels of the Slack workspace a Slack Account's user token reaches, as Slack's `users.conversations` answers it. */
export interface SlackChannelLister {
  list(token: string): Promise<SlackChannelListOutcome>;
}
