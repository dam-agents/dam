import { z } from "zod";
import { SLACK_CHANNEL_ID_RE, type SlackChannelChoice } from "api-server-api";
import { outboundFetch } from "./outbound-fetch.js";
import type {
  SlackChannelLister,
  SlackChannelListOutcome,
} from "../domain/slack-channels.js";

const CHANNELS_URL = "https://slack.com/api/users.conversations";
const PAGE_SIZE = 200;
const TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;

// UNIT_BOUNDARY_DESCRIPTION: the shape of a Slack error code, so no other text Slack sends reaches the owner.
const SLACK_ERROR_CODE = /^[a-z_]{1,64}$/;

const pageSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  channels: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        is_private: z.boolean().optional(),
        num_members: z.number().optional(),
        is_im: z.boolean().optional(),
        is_mpim: z.boolean().optional(),
      }),
    )
    .optional(),
  response_metadata: z
    .object({ next_cursor: z.string().optional() })
    .optional(),
});

async function readPage(
  token: string,
  cursor: string | undefined,
  signal: AbortSignal,
): Promise<z.infer<typeof pageSchema> | null> {
  const url = new URL(CHANNELS_URL);
  url.searchParams.set("types", "public_channel,private_channel");
  url.searchParams.set("exclude_archived", "true");
  url.searchParams.set("limit", String(PAGE_SIZE));
  if (cursor !== undefined) url.searchParams.set("cursor", cursor);
  const res = await outboundFetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  const parsed = pageSchema.safeParse(await res.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

/* UNIT_BOUNDARY_DESCRIPTION: reads the channels of a Slack workspace with the user token of a Slack Account, one page at a time, following Slack's `next_cursor`. Only channels whose id matches a channel id are kept, and direct and group messages are dropped, since a limit names channels. A Slack answer of `ok: false` keeps only its error code. */
export function createSlackChannelLister(): SlackChannelLister {
  return {
    async list(token): Promise<SlackChannelListOutcome> {
      const signal = AbortSignal.timeout(TIMEOUT_MS);
      const channels: SlackChannelChoice[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        let body: z.infer<typeof pageSchema> | null;
        try {
          body = await readPage(token, cursor, signal);
        } catch (err) {
          return {
            ok: false,
            reason:
              err instanceof Error && err.name === "TimeoutError"
                ? "timeout"
                : "unreachable",
          };
        }
        if (body === null) return { ok: false, reason: "invalid_response" };
        if (!body.ok)
          return {
            ok: false,
            reason:
              body.error !== undefined && SLACK_ERROR_CODE.test(body.error)
                ? body.error
                : "unknown_error",
          };
        for (const channel of body.channels ?? []) {
          if (
            !SLACK_CHANNEL_ID_RE.test(channel.id) ||
            channel.is_im === true ||
            channel.is_mpim === true
          )
            continue;
          channels.push({
            id: channel.id,
            name: channel.name,
            isPrivate: channel.is_private === true,
            ...(channel.num_members !== undefined
              ? { memberCount: channel.num_members }
              : {}),
          });
        }
        cursor = body.response_metadata?.next_cursor || undefined;
        if (cursor === undefined) return { ok: true, channels };
      }
      return { ok: true, channels, truncated: true };
    },
  };
}
