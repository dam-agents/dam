import { App, SocketModeReceiver } from "@slack/bolt";
import { OWNER_REQUEST_METADATA } from "../domain/owner-request-cards.js";
import {
  DM_PROPOSAL_METADATA,
  dmProposalAnswerOf,
  isOwnProposalClick,
  rawShapeOf,
  revisionOf,
} from "../domain/slack-dm-actions.js";

/* UNIT_BOUNDARY_DESCRIPTION: the message's own text as Slack sent it, before
 * anything is derived from blocks or attachments. The revision a capability
 * carries is this text's, so an edit — or a re-send that reads differently —
 * fails the click's re-read. */
function rawTextOf(event: { text?: string }): string {
  return typeof event.text === "string" ? event.text : "";
}
import { z } from "zod";
import { formatError } from "../../../core/format-error.js";
import { agentActionOf } from "../domain/channel-blocks.js";
import { FileTooLargeError } from "./slack-gateway.js";
import { keepSocketModeConnected } from "./socket-mode-reconnect.js";
import { fixedTextLogger } from "./sdk-logs.js";
import { fetchWithCurrentAppToken } from "./slack-app-token-fetch.js";
import type { SlackAppTokenSource } from "../services/slack-app-token-source.js";
import { renderSlackPostText } from "./slack-post-text.js";
import { classifySlackEdit, type SlackMessageChanged } from "./slack-edit.js";
import { slackPostOrigin } from "./slack-post-origin.js";
import { classifySlackSender } from "./slack-sender.js";
import type { SlackInboundPost, SlackSelf } from "./slack-sender.js";
import type {
  SlackChannelInfo,
  SlackConversationLookup,
  SlackEmailUser,
  SlackGateway,
  SlackGatewayHandlers,
  SlackImageFile,
  SlackMessage,
  SlackMessageReaction,
  SlackTokenResolver,
  SlackUserInfo,
  SlackWorkspace,
} from "./slack-gateway.js";

type BoltApp = InstanceType<typeof App>;
type ChatPostMessageArgs = Parameters<
  BoltApp["client"]["chat"]["postMessage"]
>[0];
type ChatUpdateArgs = Parameters<BoltApp["client"]["chat"]["update"]>[0];
type ChatPostEphemeralArgs = Parameters<
  BoltApp["client"]["chat"]["postEphemeral"]
>[0];
type FilesCompleteUploadExternalArgs = Parameters<
  BoltApp["client"]["files"]["completeUploadExternal"]
>[0];
type ViewsOpenArgs = Parameters<BoltApp["client"]["views"]["open"]>[0];
type ChatStopStreamArgs = Parameters<
  BoltApp["client"]["chat"]["stopStream"]
>[0];

export interface BoltSlackGatewayDeps {
  resolveBotToken: SlackTokenResolver;
  importHelmToken: (teamId: string, token: string) => Promise<void>;
  renewTokens: () => Promise<void>;
  forgetBotToken: (teamId: string) => void;
  helmBotToken: string | null;
  appToken: SlackAppTokenSource;
  commandName: string;
  onCredentialRejected: (teamId: string) => Promise<void>;
  companionAppIds: ReadonlySet<string>;
}

interface WorkspaceAuth {
  token: string;
  botUserId: string | null;
  botId: string | null;
  scopes: Set<string> | null;
  tested: Promise<void> | null;
}

const CHANNEL_HISTORY_PAGE_SIZE = 200;
const NO_WORKSPACE: SlackWorkspace = "";
const APP_TOKEN_SET_PER_REQUEST = "xapp-set-per-request";
const INSTALL_TOKEN_MISSING = "slack workspace is not installed";
const DEAD_CREDENTIAL = new Set([
  "invalid_auth",
  "not_authed",
  "account_inactive",
  "token_revoked",
  "token_expired",
]);

function socketModeAuth(source: SlackAppTokenSource) {
  if (source.kind === "static") return { appToken: source.token };
  return {
    appToken: APP_TOKEN_SET_PER_REQUEST,
    installerOptions: {
      clientOptions: { fetch: fetchWithCurrentAppToken(source.resolve) },
    },
  };
}

function slackRefusal(err: unknown): string | null {
  const data = (err as { data?: { error?: unknown } } | null)?.data;
  return typeof data?.error === "string" ? data.error : null;
}

/* UNIT_BOUNDARY_DESCRIPTION: the one Slack refusal the gateway acts on, kept
 * for a log line. Any other value Slack writes is its own text and is dropped
 * with the error that carried it. */
function deadCredentialCode(err: unknown): string {
  const refusal = slackRefusal(err);
  return refusal !== null && DEAD_CREDENTIAL.has(refusal) ? `, ${refusal}` : "";
}

/* UNIT_BOUNDARY_DESCRIPTION: What Slack must have said about a person for the
 * answer to be usable at all. The workspace is Slack's own attribution, never
 * the one the call asked about; the guest and external markers are required
 * booleans except `is_stranger`, which Slack reports only for the people it
 * applies to, and an absent one stays unknown. A payload that leaves any of
 * them out, or nests them as something other than a boolean, parses to nothing,
 * which the caller reads as unknown and refuses. */
const slackEmailLookupSchema = z.object({
  ok: z.literal(true),
  user: z.object({
    id: z.string().regex(/^[UW][A-Z0-9]+$/i),
    team_id: z.string().regex(/^T[A-Z0-9]+$/i),
    deleted: z.boolean(),
    is_bot: z.boolean(),
    is_app_user: z.boolean(),
    is_restricted: z.boolean(),
    is_ultra_restricted: z.boolean(),
    is_stranger: z.boolean().optional(),
    enterprise_id: z
      .string()
      .regex(/^E[A-Z0-9]+$/i)
      .optional(),
    profile: z.object({ email: z.string().min(1) }),
    enterprise_user: z
      .object({
        id: z.string().optional(),
        enterprise_id: z
          .string()
          .regex(/^E[A-Z0-9]+$/i)
          .optional(),
        is_guest: z.boolean().optional(),
        teams: z.array(z.string().regex(/^T[A-Z0-9]+$/i)).optional(),
      })
      .nullish(),
  }),
});

export function parseEmailLookup(payload: unknown): SlackEmailUser | null {
  const parsed = slackEmailLookupSchema.safeParse(payload);
  if (!parsed.success) return null;
  const { user } = parsed.data;
  /* UNIT_BOUNDARY_DESCRIPTION: Slack can report the organization at the top
   * level and inside `enterprise_user`; when both are there they must agree,
   * because a precedence rule on contradictory evidence is a guess. */
  if (
    user.enterprise_id !== undefined &&
    user.enterprise_user?.enterprise_id !== undefined &&
    user.enterprise_id !== user.enterprise_user.enterprise_id
  )
    return null;
  return {
    id: user.id,
    teamId: user.team_id,
    enterpriseId:
      user.enterprise_user?.enterprise_id ?? user.enterprise_id ?? null,
    enterpriseTeams: user.enterprise_user?.teams ?? null,
    enterpriseIsGuest: user.enterprise_user?.is_guest ?? null,
    email: user.profile.email,
    deleted: user.deleted,
    isBot: user.is_bot,
    isAppUser: user.is_app_user,
    isRestricted: user.is_restricted,
    isUltraRestricted: user.is_ultra_restricted,
    isStranger: user.is_stranger ?? null,
  };
}

function directMessageUserOf(
  channel: object & { is_im?: boolean },
): string | null {
  if (!channel.is_im || !("user" in channel)) return null;
  return typeof channel.user === "string" ? channel.user : null;
}

/* UNIT_BOUNDARY_DESCRIPTION: whether Slack says a conversation is shared
 * outside this workspace. Any of the sharing markers is enough to call it
 * shared, and a payload that carries none of them leaves the answer unknown,
 * which callers that must be sure treat as a refusal. */
function sharedReachOf(channel: {
  is_shared?: boolean;
  is_ext_shared?: boolean;
  is_org_shared?: boolean;
  is_pending_ext_shared?: boolean;
}): boolean | null {
  const markers = [
    channel.is_shared,
    channel.is_ext_shared,
    channel.is_org_shared,
    channel.is_pending_ext_shared,
  ];
  if (markers.some((marker) => marker === true)) return true;
  return channel.is_shared === false ? false : null;
}

/* UNIT_BOUNDARY_DESCRIPTION: a card the platform posted stays out of every read
 * an Agent gets, so neither an owner-request card nor a DM proposal is ever read
 * back as conversation, or as something the Agent may act on. The DM proposal
 * type is filtered only for a post this install's own app made: any app may put
 * that metadata type on its message, and another app's message is its own
 * conversation, not a card of ours to hide. */
export function notPlatformCard(
  message: {
    metadata?: { event_type?: string };
    user?: string;
    bot_id?: string;
    app_id?: string;
    bot_profile?: { app_id?: string };
  },
  self: SlackSelf,
): boolean {
  const type = message.metadata?.event_type;
  if (type === OWNER_REQUEST_METADATA) return false;
  if (type !== DM_PROPOSAL_METADATA) return true;
  return slackPostOrigin(message, self) !== "own";
}

function toSlackMessage(
  self: SlackSelf,
  m: {
    ts?: string;
    user?: string;
    text?: string;
    blocks?: unknown;
    attachments?: unknown;
    edited?: unknown;
    thread_ts?: string;
    reply_count?: number;
    latest_reply?: string;
    subtype?: string;
    bot_id?: string;
    app_id?: string;
    username?: string;
    bot_profile?: { name?: string; app_id?: string };
    metadata?: { event_type?: string; event_payload?: Record<string, unknown> };
    files?: Array<{
      id?: string;
      name?: string;
      title?: string;
      mimetype?: string;
      size?: number;
      url_private?: string;
    }>;
  },
): SlackMessage {
  const origin = slackPostOrigin(m, self);
  const metadata = m.metadata?.event_type
    ? {
        eventType: m.metadata.event_type,
        payload: m.metadata.event_payload ?? {},
      }
    : null;
  const fileIds = (m.files ?? []).flatMap((f) => (f.id ? [f.id] : []));
  const attachments = (m.files ?? []).flatMap((f): SlackImageFile[] =>
    f.id && f.url_private
      ? [
          {
            id: f.id,
            name: f.name ?? f.title ?? "",
            mimetype: f.mimetype ?? "",
            url_private: f.url_private,
            size: f.size ?? 0,
          },
        ]
      : [],
  );
  return {
    ts: m.ts,
    user: m.user,
    text: renderSlackPostText(m),
    blocks: m.blocks as SlackMessage["blocks"],
    ...(m.edited ? { edited: true } : {}),
    ...(m.thread_ts ? { threadTs: m.thread_ts } : {}),
    ...(m.reply_count ? { replyCount: m.reply_count } : {}),
    ...(m.latest_reply ? { latestReplyTs: m.latest_reply } : {}),
    ...(m.subtype ? { subtype: m.subtype } : {}),
    ...(m.bot_id ? { botId: m.bot_id } : {}),
    ...((m.username ?? m.bot_profile?.name)
      ? { botName: m.username ?? m.bot_profile?.name }
      : {}),
    ...(origin ? { origin } : {}),
    ...(metadata ? { metadata } : {}),
    ...(fileIds.length ? { fileIds } : {}),
    ...(attachments.length ? { attachments } : {}),
  };
}

const FILE_UPLOAD_ATTEMPTS = 3;

const FILE_UPLOAD_TIMEOUT_MS = 120_000;

async function postFileBytes(
  uploadUrl: string,
  token: string,
  file: Buffer,
  filename: string,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const form = new FormData();
    form.append("body", new Blob([new Uint8Array(file)]), filename);
    let status: number;
    let retryAfterS = attempt;
    try {
      const res = await fetch(uploadUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        redirect: "error",
        signal: AbortSignal.timeout(FILE_UPLOAD_TIMEOUT_MS),
      });
      await res.body?.cancel().catch(() => {});
      status = res.status;
      const header = Number(res.headers.get("retry-after"));
      if (Number.isFinite(header) && header > 0) retryAfterS = header;
    } catch (err) {
      if (attempt >= FILE_UPLOAD_ATTEMPTS) throw err;
      await new Promise((r) => setTimeout(r, retryAfterS * 1000));
      continue;
    }
    if (status === 200) return;
    const retryable = status === 429 || status >= 500;
    if (!retryable || attempt >= FILE_UPLOAD_ATTEMPTS)
      throw new Error(`file upload failed with HTTP ${status}`);
    await new Promise((r) => setTimeout(r, retryAfterS * 1000));
  }
}

export function createBoltSlackGateway(
  deps: BoltSlackGatewayDeps,
): SlackGateway {
  let app: BoltApp | null = null;
  let socketKeeper: { stop(): void } | null = null;
  const workspaces = new Map<string, WorkspaceAuth>();

  async function authFor(
    teamId: SlackWorkspace,
  ): Promise<WorkspaceAuth | null> {
    const token = await deps.resolveBotToken(teamId);
    if (!token) return null;
    const cached = workspaces.get(teamId);
    if (cached?.token === token) return cached;
    const fresh: WorkspaceAuth = {
      token,
      botUserId: null,
      botId: null,
      scopes: null,
      tested: null,
    };
    workspaces.set(teamId, fresh);
    return fresh;
  }

  async function selfOf(
    workspace: SlackWorkspace,
    botUserId?: string,
  ): Promise<SlackSelf> {
    const auth = await testedAuthFor(workspace);
    return {
      userId: botUserId ?? auth?.botUserId ?? null,
      botId: auth?.botId ?? null,
      companionAppIds: deps.companionAppIds,
    };
  }

  async function tokenFor(teamId: SlackWorkspace): Promise<string | null> {
    return (await authFor(teamId))?.token ?? null;
  }

  async function testedAuthFor(
    teamId: SlackWorkspace,
  ): Promise<WorkspaceAuth | null> {
    const auth = await authFor(teamId);
    if (!auth || !app) return auth;
    const pending = (auth.tested ??= (async () => {
      try {
        const result = await app!.client.auth.test({ token: auth.token });
        const scopes = result.response_metadata?.scopes;
        if (scopes) auth.scopes = new Set(scopes);
        if (typeof result.user_id === "string") auth.botUserId = result.user_id;
        if (typeof result.bot_id === "string") auth.botId = result.bot_id;
      } catch {
        auth.tested = null;
      }
    })());
    await pending;
    return auth;
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: Importing a bot token still set in Helm values.
   * It is the one credential that arrives without naming its workspace, so
   * Slack is asked which one it is before the socket opens, and the install
   * service turns it into that workspace's row and moves the bindings made
   * before multi-workspace support onto it. Doing it before the socket opens
   * means no message is ever routed while those bindings still name no
   * workspace.
   *
   * When Slack answers that the token is no good, it could not have served its
   * workspace anyway: nothing is imported, the socket opens, and every
   * workspace with a row is served as usual. When Slack does not answer at all,
   * nothing has been learned, so this stays a failure to start and the worker
   * retries it.
   */
  async function importHelmToken(bolt: BoltApp, token: string): Promise<void> {
    let identity;
    try {
      identity = await bolt.client.auth.test({ token });
    } catch (err) {
      const refusal = slackRefusal(err);
      if (refusal === null || !DEAD_CREDENTIAL.has(refusal)) throw err;
      process.stderr.write(
        `[slack] Slack refuses the Helm bot token (${refusal}); it was not imported, and bindings that name no workspace stay unserved\n`,
      );
      return;
    }
    if (typeof identity.team_id !== "string") {
      throw new Error("Slack did not name the Helm bot token's workspace");
    }
    await deps.importHelmToken(identity.team_id, token);
  }

  return {
    async start(handlers: SlackGatewayHandlers): Promise<boolean> {
      if (app) return true;

      const logger = fixedTextLogger("slack");
      const receiver = new SocketModeReceiver({
        ...socketModeAuth(deps.appToken),
        logger,
        autoReconnectEnabled: false,
      });
      const bolt = new App({
        receiver,
        socketMode: true,
        ignoreSelf: false,
        logger,
        authorize: async ({ teamId }) => {
          const auth = await testedAuthFor(teamId ?? NO_WORKSPACE);
          if (!auth) throw new Error(`${INSTALL_TOKEN_MISSING}: ${teamId}`);
          return {
            botToken: auth.token,
            ...(auth.botUserId ? { botUserId: auth.botUserId } : {}),
          };
        },
      });

      bolt.event("app_mention", async ({ event, context }) => {
        const workspace = event.team ?? context.teamId ?? NO_WORKSPACE;
        const sender = classifySlackSender(
          event as SlackInboundPost,
          await selfOf(workspace, context.botUserId),
        );
        if (!sender) return;
        await handlers.onMention({
          user: event.user,
          sender,
          channel: event.channel,
          ts: event.ts,
          threadTs: event.thread_ts,
          text: renderSlackPostText(event),
          files: (event as { files?: SlackImageFile[] }).files,
          teamId: workspace,
          channelType: (event as { channel_type?: string }).channel_type,
        });
      });

      bolt.event("message", async ({ event, context }) => {
        const msg = event as SlackInboundPost & {
          channel: string;
          channel_type?: string;
          ts: string;
          thread_ts?: string;
          text?: string;
          attachments?: unknown;
          team?: string;
          files?: SlackImageFile[];
        };
        const workspace = msg.team ?? context.teamId ?? NO_WORKSPACE;
        const self = await selfOf(workspace, context.botUserId);
        if (msg.subtype === "message_deleted") {
          const deleted = event as {
            deleted_ts?: string;
            previous_message?: { ts?: string };
          };
          const ts = deleted.deleted_ts ?? deleted.previous_message?.ts;
          if (!ts) return;
          await handlers.onMessageDeleted({
            channel: msg.channel,
            ts,
            teamId: workspace,
            ...(msg.channel_type ? { channelType: msg.channel_type } : {}),
          });
          return;
        }
        if (msg.subtype === "message_changed") {
          const changed = event as SlackMessageChanged;
          const edit = classifySlackEdit(changed, self);
          if (!edit || !changed.message) return;
          const direct = msg.channel_type === "im";
          const shared =
            msg.channel_type === "channel" || msg.channel_type === "group";
          if (direct ? edit.sender.kind !== "person" : !shared) return;
          await handlers.onMessageEdited({
            ...edit,
            channel: msg.channel,
            channelType: msg.channel_type,
            teamId: workspace,
            message: toSlackMessage(self, changed.message),
            files: (changed.message as { files?: SlackImageFile[] }).files,
          });
          return;
        }
        const sender = classifySlackSender(msg, self);
        if (!sender) return;
        const payload = {
          user: msg.user,
          sender,
          channel: msg.channel,
          ts: msg.ts,
          threadTs: msg.thread_ts,
          text: renderSlackPostText(msg),
          files: msg.files,
          teamId: workspace,
          channelType: msg.channel_type,
          ...(msg.channel_type === "im"
            ? {
                rawShape: rawShapeOf(msg),
                revision: revisionOf(rawTextOf(msg)),
              }
            : {}),
        };
        if (msg.channel_type === "im") {
          if (sender.kind === "person") await handlers.onDirectMessage(payload);
          return;
        }
        const text = msg.text ?? "";
        if (self.userId && text.includes(`<@${self.userId}>`)) {
          if (sender.kind !== "person") await handlers.onMention(payload);
          return;
        }
        if (msg.channel_type === "channel" || msg.channel_type === "group") {
          await handlers.onMessage(payload);
        }
      });

      bolt.event("member_joined_channel", async ({ event, context }) => {
        const joined = event as {
          user: string;
          channel: string;
          inviter?: string;
          team?: string;
        };
        const workspace = joined.team ?? context.teamId ?? NO_WORKSPACE;
        const selfId =
          context.botUserId ?? (await testedAuthFor(workspace))?.botUserId;
        if (!selfId || joined.user !== selfId) return;
        await handlers.onBotJoinedChannel({
          channel: joined.channel,
          inviter: joined.inviter,
          teamId: workspace,
        });
      });

      bolt.event("agent_session_stopped", async ({ event, context }) => {
        await handlers.onSessionStopped({
          channel: event.channel,
          threadTs: event.thread_ts,
          user: event.user,
          streamingMessageTs: event.streaming_message_ts ?? [],
          teamId: context.teamId ?? NO_WORKSPACE,
        });
      });

      bolt.command(deps.commandName, async ({ command, ack, respond }) => {
        await handlers.onCommand(
          {
            text: command.text,
            userId: command.user_id,
            channelId: command.channel_id,
            channelName: command.channel_name,
            teamId: command.team_id ?? NO_WORKSPACE,
            triggerId: command.trigger_id,
          },
          (response) =>
            response
              ? ack({
                  response_type: "ephemeral",
                  text: response.text,
                  ...(response.blocks ? { blocks: response.blocks } : {}),
                })
              : ack(),
          async (text, blocks) => {
            await respond({
              response_type: "ephemeral",
              text,
              ...(blocks ? { blocks } : {}),
            } as Parameters<typeof respond>[0]);
          },
        );
      });

      bolt.view(/.+/, async ({ ack, body, view, context }) => {
        await ack();
        const inputs: Record<string, string> = {};
        for (const block of Object.values(view.state.values))
          for (const [actionId, input] of Object.entries(block))
            if (typeof input.value === "string") inputs[actionId] = input.value;
        await handlers.onViewSubmission({
          callbackId: view.callback_id,
          privateMetadata: view.private_metadata,
          userId: body.user.id,
          teamId: context.teamId ?? body.team?.id ?? NO_WORKSPACE,
          inputs,
        });
      });

      bolt.action(/.+/, async ({ ack, body, action, context, respond }) => {
        await ack();
        if (body.type !== "block_actions" || !body.channel) return;
        const channel = body.channel;
        if (!("action_id" in action)) return;
        /* UNIT_BOUNDARY_DESCRIPTION: a platform card's click must be what it
         * looks like before anything is normalized: an ordinary button on a
         * message, with the workspace, the message and the container all naming
         * the same thing. A payload that contradicts itself enters nothing. */
        if (dmProposalAnswerOf(action.action_id) !== null) {
          /* UNIT_BOUNDARY_DESCRIPTION: a platform card's click must be what it
           * looks like before anything is normalized: a button on a message, with
           * the workspace, the message and the container all naming the same
           * thing. A payload that leaves any of that unsaid, or contradicts
           * itself, enters nothing. */
          if (
            !isOwnProposalClick({
              actionType: action.type,
              channelId: channel.id,
              contextTeamId: context.teamId,
              bodyTeamId: body.team?.id,
              messageTs: body.message?.ts,
              container: body.container,
            })
          )
            return;
        }
        if (
          action.type !== "button" &&
          action.type !== "overflow" &&
          agentActionOf(action.action_id) === null
        )
          return;
        const value =
          action.type === "button"
            ? (action.value ?? "")
            : action.type === "overflow"
              ? action.selected_option.value
              : "";
        const postTs = body.message?.ts ?? body.container?.["message_ts"];
        const threadTs =
          body.message?.["thread_ts"] ?? body.container?.["thread_ts"];
        const fields = body.state?.values;
        await handlers.onMessageAction(
          {
            actionId: action.action_id,
            value,
            ephemeral: body.container?.["is_ephemeral"] === true,
            userId: body.user.id,
            channelId: channel.id,
            ...(channel.name ? { channelName: channel.name } : {}),
            teamId: context.teamId ?? body.team?.id ?? NO_WORKSPACE,
            ...(typeof postTs === "string"
              ? {
                  post: {
                    ts: postTs,
                    ...(typeof threadTs === "string" ? { threadTs } : {}),
                    clickedAt: action.action_ts,
                    elementType: action.type,
                    ...(action.type === "button"
                      ? { label: action.text.text }
                      : { changed: { ...action } }),
                    ...(fields ? { fields: { ...fields } } : {}),
                  },
                }
              : {}),
          },
          async (message) => {
            await respond(
              (message
                ? {
                    replace_original: true,
                    response_type: "ephemeral",
                    text: message.text,
                    blocks: message.blocks,
                  }
                : { delete_original: true }) as Parameters<typeof respond>[0],
            );
          },
          async (text) => {
            await respond({
              response_type: "ephemeral",
              replace_original: false,
              text,
            });
          },
        );
      });

      const forgetWorkspace = async (teamId: string | undefined) => {
        if (!teamId) return;
        workspaces.delete(teamId);
        await deps.onCredentialRejected(teamId);
      };
      bolt.event("app_uninstalled", async ({ context }) => {
        await forgetWorkspace(context.teamId);
      });
      bolt.event("tokens_revoked", async ({ event, context }) => {
        const revoked = (event as { tokens?: { bot?: string[] } }).tokens;
        const teamId = context.teamId;
        if (!revoked?.bot?.length || !teamId) return;
        workspaces.delete(teamId);
        deps.forgetBotToken(teamId);
        const token = await deps.resolveBotToken(teamId);
        if (token) {
          try {
            await bolt.client.auth.test({ token });
            return;
          } catch (err) {
            const refusal = slackRefusal(err);
            if (refusal === null || !DEAD_CREDENTIAL.has(refusal)) return;
          }
        }
        await forgetWorkspace(teamId);
      });

      bolt.error(async (error) => {
        process.stderr.write(
          `[slack] Bolt reported an error${deadCredentialCode(error)}\n`,
        );
      });

      app = bolt;
      try {
        if (deps.helmBotToken) await importHelmToken(bolt, deps.helmBotToken);
        await bolt.start();
      } catch (err) {
        app = null;
        process.stderr.write(
          `[slack] Failed to start Slack bot${deadCredentialCode(err)}\n`,
        );
        return false;
      }
      socketKeeper = keepSocketModeConnected(receiver.client);
      void deps.renewTokens();

      return true;
    },

    async stop() {
      socketKeeper?.stop();
      socketKeeper = null;
      if (app) {
        await app.stop();
        app = null;
        workspaces.clear();
      }
    },

    async postMessage(args) {
      if (!app) return null;
      const token = await tokenFor(args.teamId);
      if (!token) return null;
      const res = await app.client.chat.postMessage({
        token,
        channel: args.channel,
        text: args.text,
        thread_ts: args.threadTs,
        blocks: args.blocks,
        ...(args.replyBroadcast ? { reply_broadcast: true } : {}),
        ...(args.unfurlLinks !== undefined
          ? { unfurl_links: args.unfurlLinks }
          : {}),
        ...(args.unfurlMedia !== undefined
          ? { unfurl_media: args.unfurlMedia }
          : {}),
        ...(args.username !== undefined ? { username: args.username } : {}),
        ...(args.iconUrl !== undefined ? { icon_url: args.iconUrl } : {}),
        ...(args.metadata
          ? {
              metadata: {
                event_type: args.metadata.eventType,
                event_payload: args.metadata.payload,
              },
            }
          : {}),
      } as ChatPostMessageArgs);
      return res.ts ? { ts: res.ts } : null;
    },

    async updateMessage(args) {
      if (!app) throw new Error("slack app not started");
      const token = await tokenFor(args.teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      await app.client.chat.update({
        token,
        channel: args.channel,
        ts: args.ts,
        text: args.text,
        blocks: args.blocks,
        metadata: {
          event_type: args.metadata.eventType,
          event_payload: args.metadata.payload,
        },
        ...(args.fileIds ? { file_ids: args.fileIds } : {}),
      } as ChatUpdateArgs);
    },

    async deleteMessage(channel, ts, teamId) {
      if (!app) throw new Error("slack app not started");
      const token = await tokenFor(teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      try {
        await app.client.chat.delete({ token, channel, ts });
        return true;
      } catch (err) {
        if (!formatError(err).includes("message_not_found")) throw err;
        return false;
      }
    },

    async deleteFile(fileId, teamId) {
      if (!app) throw new Error("slack app not started");
      const token = await tokenFor(teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      try {
        await app.client.files.delete({ token, file: fileId });
      } catch (err) {
        if (!/file_not_found|file_deleted/.test(formatError(err))) throw err;
      }
    },

    async openModal(args) {
      if (!app) throw new Error("slack app not started");
      const token = await tokenFor(args.teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      await app.client.views.open({
        token,
        trigger_id: args.triggerId,
        view: args.view,
      } as unknown as ViewsOpenArgs);
    },

    async postEphemeral(args) {
      if (!app || !args.user) return;
      const token = await tokenFor(args.teamId);
      if (!token) return;
      await app.client.chat.postEphemeral({
        token,
        channel: args.channel,
        user: args.user,
        thread_ts: args.threadTs,
        text: args.text,
        ...(args.blocks ? { blocks: args.blocks } : {}),
        ...(args.username ? { username: args.username } : {}),
        ...(args.iconUrl ? { icon_url: args.iconUrl } : {}),
      } as ChatPostEphemeralArgs);
    },

    async stopStream(args) {
      if (!app) throw new Error("slack app not started");
      const token = await tokenFor(args.teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      await app.client.chat.stopStream({
        token,
        channel: args.channel,
        ts: args.ts,
        ...(args.markdownText !== undefined
          ? { markdown_text: args.markdownText }
          : {}),
        ...(args.blocks !== undefined ? { blocks: args.blocks } : {}),
      } as ChatStopStreamArgs);
    },

    async setStatus(args) {
      if (!app) throw new Error("slack app not started");
      const token = await tokenFor(args.teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      const session = {
        token,
        channel_id: args.channel,
        thread_ts: args.threadTs,
      };
      try {
        await app.client.agents.sessions.setStatus({
          ...session,
          status: args.status ? "processing" : "active",
        });
      } catch (err) {
        if (slackRefusal(err) === null) throw err;
        await app.client.assistant.threads.setStatus({
          ...session,
          status: args.status,
        });
      }
    },

    async addReaction(args) {
      if (!app) return;
      const token = await tokenFor(args.teamId);
      if (!token) return;
      await app.client.reactions.add({
        token,
        channel: args.channel,
        timestamp: args.ts,
        name: args.name,
      });
    },

    async getThreadReplies(args) {
      if (!app) return { messages: [], hasMore: false };
      const token = await tokenFor(args.teamId);
      if (!token) return { messages: [], hasMore: false };
      const replies = await app.client.conversations.replies({
        token,
        channel: args.channel,
        ts: args.threadTs,
        limit: args.limit,
        ...(args.oldest ? { oldest: args.oldest } : {}),
        ...(args.latest ? { latest: args.latest } : {}),
        ...(args.inclusive ? { inclusive: true } : {}),
        include_all_metadata: true,
      });
      const self = await selfOf(args.teamId);
      return {
        messages: (replies.messages ?? [])
          .filter((m) => notPlatformCard(m, self))
          .map((m) => toSlackMessage(self, m)),
        hasMore: Boolean(
          replies.has_more || replies.response_metadata?.next_cursor,
        ),
      };
    },

    async getMessage(args) {
      if (!app) return null;
      const token = await tokenFor(args.teamId);
      if (!token) return null;
      const page = args.threadTs
        ? await app.client.conversations.replies({
            token,
            channel: args.channel,
            ts: args.threadTs,
            latest: args.ts,
            inclusive: true,
            limit: 1,
            include_all_metadata: true,
          })
        : await app.client.conversations.history({
            token,
            channel: args.channel,
            latest: args.ts,
            inclusive: true,
            limit: 1,
            include_all_metadata: true,
          });
      const found = (page.messages ?? []).find((m) => m.ts === args.ts);
      return found
        ? { ...toSlackMessage(await selfOf(args.teamId), found), ts: args.ts }
        : null;
    },

    async getChannelHistory(args) {
      if (!app) return { messages: [], hasMore: false };
      const token = await tokenFor(args.teamId);
      if (!token) return { messages: [], hasMore: false };
      const pageSize = Math.min(args.limit, CHANNEL_HISTORY_PAGE_SIZE);
      const self = await selfOf(args.teamId);
      const newestFirst: SlackMessage[] = [];
      let cursor: string | undefined;
      for (;;) {
        const history = await app.client.conversations.history({
          token,
          channel: args.channel,
          limit: pageSize,
          ...(args.oldest ? { oldest: args.oldest } : {}),
          ...(args.latest ? { latest: args.latest } : {}),
          ...(cursor ? { cursor } : {}),
          include_all_metadata: true,
        });
        newestFirst.push(
          ...(history.messages ?? [])
            .filter((m) => notPlatformCard(m, self))
            .map((m) => toSlackMessage(self, m)),
        );
        cursor = history.response_metadata?.next_cursor || undefined;
        const olderRemain = Boolean(history.has_more || cursor);
        if (newestFirst.length >= args.limit) {
          return {
            messages: newestFirst.slice(0, args.limit),
            hasMore: olderRemain || newestFirst.length > args.limit,
          };
        }
        if (!cursor) return { messages: newestFirst, hasMore: false };
      }
    },

    async reserveFile(args) {
      if (!app) throw new Error("slack app not started");
      const token = await tokenFor(args.teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      const reserved = await app.client.files.getUploadURLExternal({
        token,
        filename: args.filename,
        length: args.length,
      });
      if (!reserved.upload_url || !reserved.file_id)
        throw new Error("files.getUploadURLExternal returned no upload URL");
      return { fileId: reserved.file_id, uploadUrl: reserved.upload_url };
    },

    async sendFileBytes(args) {
      const token = await tokenFor(args.teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      await postFileBytes(
        args.reserved.uploadUrl,
        token,
        args.file,
        args.filename,
      );
    },

    async shareFile(args) {
      if (!app) throw new Error("slack app not started");
      const token = await tokenFor(args.teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      await app.client.files.completeUploadExternal({
        token,
        files: [{ id: args.fileId, title: args.title ?? args.filename }],
        ...(args.channelId ? { channel_id: args.channelId } : {}),
        ...(args.threadTs ? { thread_ts: args.threadTs } : {}),
        ...(args.blocks ? { blocks: args.blocks } : {}),
        ...(args.username !== undefined ? { username: args.username } : {}),
        ...(args.iconUrl !== undefined ? { icon_url: args.iconUrl } : {}),
      } as FilesCompleteUploadExternalArgs);
    },

    async fileShareTs(fileId, channelId, teamId) {
      if (!app) throw new Error("slack app not started");
      const token = await tokenFor(teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      const { file } = await app.client.files.info({ token, file: fileId });
      const shares = [
        ...(file?.shares?.public?.[channelId] ?? []),
        ...(file?.shares?.private?.[channelId] ?? []),
      ];
      return shares.find((share) => share.ts)?.ts ?? null;
    },

    async downloadFile(
      urlPrivate: string,
      maxBytes: number,
      teamId: SlackWorkspace,
    ): Promise<ArrayBuffer> {
      const token = await tokenFor(teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      const res = await fetch(urlPrivate, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status}`);
      }
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body?.cancel().catch(() => {});
        throw new FileTooLargeError(maxBytes);
      }
      const body = res.body;
      if (!body) return new ArrayBuffer(0);
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = body.getReader();
      let overBudget = false;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            overBudget = true;
            throw new FileTooLargeError(maxBytes);
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
        if (overBudget) await body.cancel().catch(() => {});
      }
      const out = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return out.buffer;
    },

    async listBotChannels(teamId: SlackWorkspace): Promise<SlackChannelInfo[]> {
      if (!app) return [];
      const token = await tokenFor(teamId);
      if (!token) return [];
      const channels: SlackChannelInfo[] = [];
      let cursor: string | undefined;
      do {
        const page = await app.client.users.conversations({
          token,
          types: "public_channel,private_channel",
          exclude_archived: true,
          limit: 200,
          cursor,
        });
        for (const c of page.channels ?? []) {
          if (c.id)
            channels.push({
              id: c.id,
              name: c.name ?? c.id,
              isPrivate: !!c.is_private,
            });
        }
        cursor = page.response_metadata?.next_cursor || undefined;
      } while (cursor);
      return channels;
    },

    async getConversationInfo(
      channelId: string,
      teamId: SlackWorkspace,
    ): Promise<SlackConversationLookup> {
      if (!app) return { kind: "no-credential" };
      const token = await tokenFor(teamId);
      if (!token) return { kind: "no-credential" };
      try {
        const info = await app.client.conversations.info({
          token,
          channel: channelId,
        });
        if (!info.channel) return { kind: "not-found" };
        const isDirectMessage = !!info.channel.is_im || !!info.channel.is_mpim;
        return {
          kind: "found",
          isMember: isDirectMessage
            ? true
            : typeof info.channel.is_member === "boolean"
              ? info.channel.is_member
              : null,
          isDirectMessage,
          isGroupDirectMessage: !!info.channel.is_mpim,
          /* UNIT_BOUNDARY_DESCRIPTION: only a flag Slack actually set names the
           * kind; a conversation whose flags it omitted is unknown, never a
           * channel by default. */
          channelKind:
            info.channel.is_im === true
              ? "im"
              : info.channel.is_mpim === true
                ? "mpim"
                : info.channel.is_channel === true
                  ? "channel"
                  : null,
          name: info.channel.name ?? null,
          directMessageUser: directMessageUserOf(info.channel),
          isShared: sharedReachOf(info.channel),
          isArchived:
            typeof info.channel.is_archived === "boolean"
              ? info.channel.is_archived
              : null,
        };
      } catch (err) {
        if (formatError(err).includes("channel_not_found"))
          return { kind: "not-found" };
        throw err;
      }
    },

    async listConversationMembers(
      channelId: string,
      teamId: SlackWorkspace,
    ): Promise<string[] | null> {
      if (!app) return null;
      const token = await tokenFor(teamId);
      if (!token) return null;
      const members: string[] = [];
      let cursor: string | undefined;
      try {
        do {
          const page = await app.client.conversations.members({
            token,
            channel: channelId,
            limit: 200,
            ...(cursor ? { cursor } : {}),
          });
          members.push(...(page.members ?? []));
          cursor = page.response_metadata?.next_cursor || undefined;
        } while (cursor);
      } catch (err) {
        process.stderr.write(
          `[slack] members of a conversation could not be read${deadCredentialCode(err)}\n`,
        );
        return null;
      }
      return members;
    },

    async listSharedChannels(userId: string, teamId: SlackWorkspace) {
      if (!app) return [];
      const token = await tokenFor(teamId);
      if (!token) return [];
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        let page;
        try {
          page = await app.client.users.conversations({
            token,
            user: userId,
            types: "public_channel,private_channel",
            exclude_archived: true,
            limit: 200,
            cursor,
          });
        } catch (err) {
          if (formatError(err).includes("user_not_found")) return [];
          throw err;
        }
        for (const c of page.channels ?? []) {
          if (c.id) ids.push(c.id);
        }
        cursor = page.response_metadata?.next_cursor || undefined;
      } while (cursor);
      return ids;
    },

    async getUserInfo(
      userId: string,
      teamId: SlackWorkspace,
    ): Promise<SlackUserInfo | null> {
      if (!app) return null;
      const token = await tokenFor(teamId);
      if (!token) return null;
      let info;
      try {
        info = await app.client.users.info({ token, user: userId });
      } catch (err) {
        if (formatError(err).includes("user_not_found")) return null;
        throw err;
      }
      const user = info.user;
      if (!user?.id) return null;
      const profile = user.profile ?? {};
      return {
        id: user.id,
        ...(user.name ? { username: user.name } : {}),
        ...(user.real_name || profile.real_name
          ? { realName: user.real_name ?? profile.real_name }
          : {}),
        ...(profile.display_name ? { displayName: profile.display_name } : {}),
        ...(profile.title ? { title: profile.title } : {}),
        ...(profile.pronouns ? { pronouns: profile.pronouns } : {}),
        ...(profile.email ? { email: profile.email } : {}),
        ...(user.tz ? { timezone: user.tz } : {}),
        ...(user.tz_label ? { timezoneLabel: user.tz_label } : {}),
        ...(profile.status_text ? { statusText: profile.status_text } : {}),
        ...(profile.status_emoji ? { statusEmoji: profile.status_emoji } : {}),
        ...(user.is_bot !== undefined ? { isBot: user.is_bot } : {}),
        ...(user.deleted !== undefined ? { isDeleted: user.deleted } : {}),
      };
    },

    async lookupUserByEmail(
      email: string,
      teamId: SlackWorkspace,
    ): Promise<SlackEmailUser | null> {
      if (!app) return null;
      const token = await tokenFor(teamId);
      if (!token) return null;
      let info: unknown;
      try {
        info = await app.client.users.lookupByEmail({ token, email });
      } catch (err) {
        if (slackRefusal(err) === "users_not_found") return null;
        throw err;
      }
      const user = parseEmailLookup(info);
      if (!user) {
        process.stderr.write(
          "[slack] users.lookupByEmail did not say who that mailbox belongs to; " +
            "the bridge treats the answer as unknown\n",
        );
      }
      return user;
    },

    async getMessageReactions(
      channel: string,
      ts: string,
      teamId: SlackWorkspace,
    ): Promise<SlackMessageReaction[] | null> {
      if (!app) return null;
      const token = await tokenFor(teamId);
      if (!token) return null;
      let result;
      try {
        result = await app.client.reactions.get({
          token,
          channel,
          timestamp: ts,
          full: true,
        });
      } catch (err) {
        if (formatError(err).includes("message_not_found")) return null;
        throw err;
      }
      return (result.message?.reactions ?? []).map((r) => ({
        name: r.name ?? "",
        count: r.count ?? 0,
        users: r.users ?? [],
      }));
    },

    async getFileInfo(fileId, teamId) {
      if (!app) return null;
      const token = await tokenFor(teamId);
      if (!token) return null;
      let result;
      try {
        result = await app.client.files.info({ token, file: fileId });
      } catch (err) {
        if (slackRefusal(err) === "file_not_found") return null;
        throw err;
      }
      const f = result.file;
      if (!f?.id || !f.url_private) return null;
      const sharedIn = new Set([
        ...(f.channels ?? []),
        ...(f.groups ?? []),
        ...(f.ims ?? []),
        ...Object.keys(f.shares?.public ?? {}),
        ...Object.keys(f.shares?.private ?? {}),
      ]);
      return {
        file: {
          id: f.id,
          name: f.name ?? f.title ?? "",
          mimetype: f.mimetype ?? "",
          url_private: f.url_private,
          size: f.size ?? 0,
        },
        uploader: f.user ?? null,
        sharedIn: [...sharedIn],
      };
    },

    async getPermalink(
      channel: string,
      ts: string,
      teamId: SlackWorkspace,
    ): Promise<string | null> {
      if (!app) return null;
      const token = await tokenFor(teamId);
      if (!token) return null;
      try {
        const result = await app.client.chat.getPermalink({
          token,
          channel,
          message_ts: ts,
        });
        return result.permalink ?? null;
      } catch {
        return null;
      }
    },

    async openDirectMessage(
      userId: string,
      teamId: SlackWorkspace,
    ): Promise<string> {
      if (!app) throw new Error("slack bot not running");
      const token = await tokenFor(teamId);
      if (!token) throw new Error(INSTALL_TOKEN_MISSING);
      const opened = await app.client.conversations.open({
        token,
        users: userId,
      });
      const id = opened.channel?.id;
      if (!id) throw new Error("Slack returned no conversation id");
      return id;
    },

    async getGrantedScopes(
      teamId: SlackWorkspace,
    ): Promise<Set<string> | null> {
      if (!app) return null;
      return (await testedAuthFor(teamId))?.scopes ?? null;
    },

    async getBotUserId(teamId: SlackWorkspace): Promise<string | null> {
      if (!app) return null;
      return (await testedAuthFor(teamId))?.botUserId ?? null;
    },
  };
}
