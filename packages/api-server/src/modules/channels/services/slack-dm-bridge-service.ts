import type {
  SlackDmConnectView,
  SlackDmDisconnectView,
  SlackDmStatusView,
} from "api-server-api";
import { isSlackDirectMessageId } from "api-server-api";
import type { ExternalLink } from "./identity-link-service.js";
import {
  acceptDirectMessage,
  acceptEmailMatch,
  missingRequiredScopes,
  slackDmHello,
} from "../domain/slack-dm-bridge.js";
import { getLogger } from "../../../core/logger.js";
import type {
  SlackDmBridge,
  SlackDmBridgeState,
} from "../infrastructure/slack-dm-bridges-repository.js";
import type {
  SlackConversationLookup,
  SlackEmailUser,
  SlackWorkspaceIdentity,
} from "../infrastructure/slack-gateway.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Why the Bridge refused, as a code the caller
 * classifies and a sentence it can show. Every refusal leaves the platform as
 * it was: nothing is deleted to compensate for a step that failed, because what
 * exists may predate the Bridge.
 */
export type SlackDmFailureCode =
  | "off"
  | "unavailable"
  | "agent-not-found"
  | "linked-to-another-account"
  | "linked-to-another-workspace"
  | "opted-out"
  | "not-a-direct-message"
  | "slack-failed";

/** UNIT_BOUNDARY_DESCRIPTION: the part of a connect that persisted before a
 *  later step failed, so a caller is told what now exists rather than only what
 *  did not happen. */
export interface SlackDmDestination {
  teamId: string;
  slackUserId: string;
  dmChannelId: string;
}

export type SlackDmFailurePartial = SlackDmDestination & {
  link?: "created" | "existing";
  binding?: "created" | "existing";
  helloPosted?: boolean;
};

export type SlackDmConnectOutcome = SlackDmConnectView;

export type SlackDmResult<T> =
  | ({ ok: true } & T)
  | {
      ok: false;
      code: SlackDmFailureCode;
      message: string;
      partial?: SlackDmFailurePartial;
    };

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Bridge's own record, as the service needs it.
 * Undoing a pairing reads the record it settled rather than today's bindings
 * and links, so a revoke still finishes after a logout removed the link or a
 * failed step removed the binding.
 */
export interface SlackDmBridgeStore {
  settleConnect(input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    dmChannelId: string;
    slackUserId: string;
    insertEmailLink: boolean;
  }): Promise<
    | {
        ok: true;
        link: {
          keycloakSub: string;
          source: "oauth" | "email";
          teamId: string | null;
        };
        linkCreated: boolean;
        binding: { created: boolean; isDefault: boolean };
        bridge: {
          created: boolean;
          state: SlackDmBridgeState;
          generation: number;
        };
      }
    | {
        ok: false;
        code: "linked-to-another-account" | "linked-to-another-workspace";
        link: {
          keycloakSub: string;
          source: "oauth" | "email";
          teamId: string | null;
        };
      }
    | { ok: false; code: "opted-out" }
  >;
  /* UNIT_BOUNDARY_DESCRIPTION: whether this person closed their DM with the app
   *  in this workspace, which is what keeps the one-click proof from vouching
   *  for an account its owner walked away from. */
  optedOut(teamId: string, slackUserId: string): Promise<boolean>;
  find(
    agentId: string,
    teamId: string,
    dmChannelId: string,
  ): Promise<SlackDmBridge | null>;
  listForAgent(agentId: string): Promise<SlackDmBridge[]>;
  claimHello(
    agentId: string,
    teamId: string,
    dmChannelId: string,
    slackUserId: string,
  ): Promise<string | null>;
  recordHello(
    agentId: string,
    teamId: string,
    dmChannelId: string,
    slackUserId: string,
    token: string,
  ): Promise<boolean>;
  releaseHello(
    agentId: string,
    teamId: string,
    dmChannelId: string,
    slackUserId: string,
    token: string,
  ): Promise<boolean>;
  bindingsInConversation(
    teamId: string,
    dmChannelId: string,
  ): Promise<{ agentId: string; owner: string }[]>;
  listForConversation(
    teamId: string,
    dmChannelId: string,
  ): Promise<SlackDmBridge[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: the revoke is one serialized repository
   * operation — the generation it read is checked, every delete runs under the
   * user's lock, and only then is the record marked — so a reconnect can never
   * lose the binding and threads a stale revoke would have deleted. */
  revokeBridge(input: {
    agentId: string;
    teamId: string;
    dmChannelId: string;
    slackUserId: string;
    ownerSub: string;
    generation: number;
    /* UNIT_BOUNDARY_DESCRIPTION: the record's own birthday, so a row recreated
     * after this revoke read its predecessor is not mistaken for it. */
    createdAt: Date;
  }): Promise<
    | { outcome: "revoked"; threadsReleased: number; linksRemoved: number }
    | { outcome: "superseded" | "absent" }
  >;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Everything the Bridge needs from the platform and
 * from Slack, as ports, so the pairing rules can be checked without a database
 * or a workspace. `teamId` always names the Slack workspace a call acts for,
 * and `workspace` carries that workspace's identity as its install recorded it;
 * nothing here guesses either.
 */
export interface SlackDmBridgePorts {
  trustedWorkspaces: readonly string[];
  slackConfigured: boolean;
  activeWorkspaces: () => Promise<SlackWorkspaceIdentity[]>;
  grantedScopes: (teamId: string) => Promise<string[] | null>;
  verifiedEmailOf: (keycloakSub: string) => Promise<string | null>;
  linksOf: (keycloakSub: string) => Promise<ExternalLink[]>;
  lookupUserByEmail: (
    email: string,
    teamId: string,
  ) => Promise<SlackEmailUser | null>;
  openDirectMessage: (slackUserId: string, teamId: string) => Promise<string>;
  conversationInfo: (
    channelId: string,
    teamId: string,
  ) => Promise<SlackConversationLookup>;
  agentOf: (
    agentId: string,
    keycloakSub: string,
  ) => Promise<{ id: string; name: string } | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: how long `ownsSlackAccount` waits for the
   * directory and Slack before it answers no. */
  proofTimeoutMs?: number;
  /* UNIT_BOUNDARY_DESCRIPTION: who a Slack person who wrote first might be: the
   * account a link names, else the account holding the mailbox Slack reports.
   * Only a candidate — the pairing proves it as `connect` does. */
  linkedOwnerOf: (slackUserId: string) => Promise<string | null>;
  ownerByEmail: (email: string) => Promise<string | null>;
  assistantOf: (keycloakSub: string) => Promise<string | null>;
  bridges: SlackDmBridgeStore;
  /* UNIT_BOUNDARY_DESCRIPTION: reports a link this pairing created, for the
   * attribution that reads it; a refused or existing link announces nothing. */
  announceEmailLink: (slackUserId: string, keycloakSub: string) => void;
  /* UNIT_BOUNDARY_DESCRIPTION: `sent` is Slack taking the message, `refused`
   * is Slack saying it did not and so no message exists, and `unknown` is a
   * call nobody saw the answer to — which the greeting never repeats at once,
   * because a duplicate is worse than a late one. */
  postHello: (
    agentId: string,
    slackChannelId: string,
    text: string,
  ) => Promise<"sent" | "refused" | "unknown">;
  /* UNIT_BOUNDARY_DESCRIPTION: the web app's page for an Agent, where its owner
   * changes what it does — the page the DM's hello links instead of naming a
   * place the person has to find. */
  webUrlOf: (agentId: string) => string;
  brandShort: string;
}

export interface SlackDmBridgeService {
  status(keycloakSub: string): Promise<SlackDmStatusView>;
  connect(
    keycloakSub: string,
    input: { agentId: string; purpose?: string },
  ): Promise<SlackDmResult<SlackDmConnectOutcome>>;
  disconnect(
    keycloakSub: string,
    input: { agentId: string },
  ): Promise<SlackDmResult<SlackDmDisconnectView>>;
  /** UNIT_BOUNDARY_DESCRIPTION: the in-chat unbind, which releases only a DM
   *  this Bridge recorded for that Agent, and reports an unfinished revoke. */
  releaseInChat(input: {
    agentId: string;
    teamId: string;
    slackChannelId: string;
  }): Promise<SlackDmReleaseOutcome>;
  /** UNIT_BOUNDARY_DESCRIPTION: what a DM the Bridge recorded is doing right
   *  now, for the in-chat command to resolve and authorize, and for it to find
   *  a revoke that still has to finish after the binding is gone. */
  pendingInChat(input: {
    teamId: string;
    slackChannelId: string;
  }): Promise<
    { agentId: string; ownerSub: string; state: "active" | "revoking" }[]
  >;
  /** UNIT_BOUNDARY_DESCRIPTION: whether the signed-in account is, by the
   *  pairing's own proof, the Slack person named: their verified mailbox finds
   *  exactly that person, an ordinary member of a trusted workspace that
   *  grants the scopes. A sign-in link proves nothing about who opened it, so
   *  only this answer may stand in for the person's own confirmation. Any
   *  doubt, failure or slow answer is no. */
  ownsSlackAccount(
    keycloakSub: string,
    input: { teamId: string; slackUserId: string },
  ): Promise<boolean>;
  /** UNIT_BOUNDARY_DESCRIPTION: pairs the DM a person just wrote in, which
   *  nothing answers yet, with their assistant — only when `connect` would
   *  pair that very person and DM in that workspace, and never a DM the Bridge
   *  recorded before, so one the person released stays released. */
  pairOnInbound(input: {
    teamId: string;
    dmChannelId: string;
    slackUserId: string;
    email: string | null;
  }): Promise<{ agentId: string } | null>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: how an in-chat release ended — `none` for a DM the
 * Bridge never recorded, `revoked` when everything went, `incomplete` when the
 * DM is closed but cleanup must be run again, and `failed` when the record
 * could not even be closed, in which case nothing was deleted and the caller
 * must not claim that anything is closed.
 */
export type SlackDmReleaseOutcome =
  "none" | "revoked" | "superseded" | "failed";

function refusal(
  code: SlackDmFailureCode,
  message: string,
  partial?: SlackDmFailurePartial,
): Extract<SlackDmResult<never>, { ok: false }> {
  return { ok: false, code, message, ...(partial ? { partial } : {}) };
}

export interface SlackDmRevokeDeps {
  bridges: Pick<
    SlackDmBridgeStore,
    "find" | "revokeBridge" | "listForConversation"
  >;
}

export type SlackDmRevokeResult =
  | { ok: true; marked: boolean; threadsReleased: number; linksRemoved: number }
  | {
      ok: false;
      marked: boolean;
      superseded: boolean;
      threadsReleased: number;
      linksRemoved: number;
    };

export interface SlackDmRevoker {
  revoke(record: SlackDmBridge): Promise<
    | {
        ok: true;
        marked: boolean;
        threadsReleased: number;
        linksRemoved: number;
      }
    | {
        ok: false;
        marked: boolean;
        threadsReleased: number;
        linksRemoved: number;
      }
  >;
  releaseInChat(input: {
    agentId: string;
    teamId: string;
    slackChannelId: string;
  }): Promise<SlackDmReleaseOutcome>;
  /** UNIT_BOUNDARY_DESCRIPTION: what a DM the Bridge recorded is doing right
   *  now, for the in-chat command to resolve and authorize, and for it to find
   *  a revoke that still has to finish after the binding is gone. */
  pendingInChat(input: {
    teamId: string;
    slackChannelId: string;
  }): Promise<
    { agentId: string; ownerSub: string; state: "active" | "revoking" }[]
  >;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: how an in-chat release ended — `none` for a DM the
 * Bridge never recorded, `revoked` when everything went, `incomplete` when the
 * DM is closed but cleanup must be run again, and `failed` when the record
 * could not even be closed, in which case nothing was deleted and the caller
 * must not claim that anything is closed.
 */
/**
 * UNIT_BOUNDARY_DESCRIPTION: Release what the record settled, in an order a
 * retry can finish after any failure: the state refuses turns and delivery
 * before anything is deleted, every step is idempotent, and the link goes last
 * and only when no binding is left in that exact DM. A failure leaves the
 * record `revoking` and is reported, never swallowed.
 */
export function createSlackDmRevoker(deps: SlackDmRevokeDeps): SlackDmRevoker {
  async function revoke(record: SlackDmBridge) {
    const released = await deps.bridges
      .revokeBridge({
        agentId: record.agentId,
        teamId: record.teamId,
        dmChannelId: record.dmChannelId,
        slackUserId: record.slackUserId,
        ownerSub: record.ownerSub,
        generation: record.generation,
        createdAt: record.createdAt,
      })
      .catch(() => ({ outcome: "failed" as const }));
    if (released.outcome === "revoked")
      return {
        ok: true as const,
        marked: true,
        superseded: false,
        threadsReleased: released.threadsReleased,
        linksRemoved: released.linksRemoved,
      };
    return {
      ok: false as const,
      marked: false,
      superseded: released.outcome === "superseded",
      threadsReleased: 0,
      linksRemoved: 0,
    };
  }

  return {
    revoke,
    async releaseInChat({ agentId, teamId, slackChannelId }) {
      if (!isSlackDirectMessageId(slackChannelId)) return "none";
      const record = await deps.bridges.find(agentId, teamId, slackChannelId);
      if (!record) return "none";
      const released = await revoke(record);
      if (released.ok) return "revoked";
      if (released.superseded) return "superseded";
      return "failed";
    },

    async pendingInChat({ teamId, slackChannelId }) {
      if (!isSlackDirectMessageId(slackChannelId)) return [];
      return (await deps.bridges.listForConversation(teamId, slackChannelId))
        .filter(
          (
            record,
          ): record is SlackDmBridge & { state: "active" | "revoking" } =>
            record.state !== "revoked",
        )
        .map((record) => ({
          agentId: record.agentId,
          ownerSub: record.ownerSub,
          state: record.state,
        }));
    },
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What a greeting's send actually was. Only a result
 * that carries Slack's own refusal is a `refused` — nothing was posted, so its
 * claim may be given back and the next connect greets straight away. A plain
 * error is a call whose answer nobody saw — a throw, a timeout, a lost reply —
 * and stays `unknown`, because a message may exist that nobody saw and a second
 * greeting is worse than a late one.
 */
export async function greetingOutcome(
  send: () => Promise<unknown>,
): Promise<"sent" | "refused" | "unknown"> {
  let result: unknown;
  try {
    result = await send();
  } catch {
    return "unknown";
  }
  if (result !== null && typeof result === "object") {
    if ("refused" in result && typeof result.refused === "string")
      return "refused";
    if ("error" in result) return "unknown";
  }
  return "sent";
}

export function createSlackDmBridgeService(
  deps: SlackDmBridgePorts,
): SlackDmBridgeService {
  /* UNIT_BOUNDARY_DESCRIPTION: The workspaces a lookup may touch, in the order
   * the operator wrote them: a trusted, still-active install whose granted set
   * is known to carry every scope the Bridge needs. An unknown grant set is not
   * a grant — that is what `hasScope` answers elsewhere and must not here. */
  async function searchableWorkspaces(onlyTeam?: string): Promise<{
    workspaces: SlackWorkspaceIdentity[];
    scopesMissing: boolean;
  }> {
    const active = (await deps.activeWorkspaces()).filter(
      (workspace) => onlyTeam === undefined || workspace.teamId === onlyTeam,
    );
    /* UNIT_BOUNDARY_DESCRIPTION: an install that recorded no organization is
     * not ready for the Bridge at all — not even for an owner whose link is
     * already proven — because the workspace cannot be shown to be the one the
     * pairing would vouch for. Reinstalling it records the identity. */
    const trusted = deps.trustedWorkspaces.flatMap((teamId) =>
      active.filter(
        (workspace) =>
          workspace.teamId === teamId && workspace.enterpriseId !== null,
      ),
    );
    const workspaces: SlackWorkspaceIdentity[] = [];
    let scopesMissing = false;
    for (const workspace of trusted) {
      const scopes = await deps
        .grantedScopes(workspace.teamId)
        .catch(() => null);
      if (missingRequiredScopes(scopes).length === 0)
        workspaces.push(workspace);
      else scopesMissing = true;
    }
    return { workspaces, scopesMissing };
  }

  async function status(
    keycloakSub: string,
    onlyTeam?: string,
  ): Promise<SlackDmStatusView> {
    if (!deps.slackConfigured || deps.trustedWorkspaces.length === 0)
      return { state: "off", reason: "feature-off" };
    const { workspaces, scopesMissing } = await searchableWorkspaces(onlyTeam);
    if (workspaces.length === 0)
      return {
        state: "unavailable",
        reason: scopesMissing ? "scopes" : "no-trusted-workspace",
      };

    const links = (await deps.linksOf(keycloakSub)).filter((link) =>
      workspaces.some((workspace) => workspace.teamId === link.teamId),
    );
    if (links.length > 0) {
      return {
        state: "linked",
        teamId: links[0]!.teamId ?? undefined,
        slackUserId: links[0]!.externalUserId,
      };
    }

    /* UNIT_BOUNDARY_DESCRIPTION: An unreachable directory is not an unverified
     * mailbox — it is no answer at all, and the pairing fails closed either way. */
    const email = await deps.verifiedEmailOf(keycloakSub).catch(() => null);
    if (!email) return { state: "unavailable", reason: "email" };
    for (const workspace of workspaces) {
      const user = await emailMatchIn(email, workspace);
      if (!user) continue;
      return {
        state: "pairable",
        teamId: workspace.teamId,
        slackUserId: user.id,
      };
    }
    return { state: "unavailable", reason: "no-match" };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the one mailbox match every caller uses: the
   * Slack person Slack finds by the owner's verified mailbox, when the
   * workspace vouches for them, else nobody. */
  async function emailMatchIn(
    email: string,
    workspace: SlackWorkspaceIdentity,
  ): Promise<SlackEmailUser | null> {
    const user = await deps.lookupUserByEmail(email, workspace.teamId);
    return user && acceptEmailMatch(user, email, workspace) === null
      ? user
      : null;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: The 1:1 DM with the matched person, or the
   * refusal that says why the conversation is not that. Opening first and
   * settling state after is what keeps a failed connect from leaving a link
   * that routes platform notices to someone the Bridge never reached. */
  async function openOwnerDm(
    slackUserId: string,
    teamId: string,
  ): Promise<
    | { ok: true; channelId: string }
    | { ok: false; code: SlackDmFailureCode; message: string }
  > {
    let channelId: string;
    try {
      channelId = await deps.openDirectMessage(slackUserId, teamId);
    } catch {
      return refusal(
        "slack-failed",
        "Slack could not open the direct message.",
      );
    }
    const info = await deps.conversationInfo(channelId, teamId);
    if (info.kind !== "found")
      return refusal(
        "not-a-direct-message",
        "Slack did not show the conversation as a direct message with that person.",
      );
    const rejected = acceptDirectMessage(info, slackUserId);
    if (rejected === "not-a-dm")
      return refusal(
        "not-a-direct-message",
        "That conversation is a group direct message, not a 1:1 with the person.",
      );
    if (rejected === "dm-with-someone-else")
      return refusal(
        "not-a-direct-message",
        "That conversation is a direct message with someone else.",
      );
    return { ok: true, channelId };
  }

  const revoker = createSlackDmRevoker({ bridges: deps.bridges });

  async function connect(
    keycloakSub: string,
    input: { agentId: string; purpose?: string },
    onlyTeam?: string,
  ): Promise<SlackDmResult<SlackDmConnectOutcome>> {
    const agent = await deps.agentOf(input.agentId, keycloakSub);
    if (!agent) return refusal("agent-not-found", "That agent is not yours.");

    const state = await status(keycloakSub, onlyTeam);
    if (state.state === "off") return refusal("off", "email pairing is off");
    if (state.state === "unavailable")
      return refusal("unavailable", `pairing is unavailable: ${state.reason}`);
    const teamId = state.teamId;
    const slackUserId = state.slackUserId;
    if (!teamId || !slackUserId)
      return refusal("unavailable", "pairing is unavailable");

    const dm = await openOwnerDm(slackUserId, teamId);
    if (!dm.ok) return dm;
    const destination = {
      teamId,
      slackUserId,
      dmChannelId: dm.channelId,
    };

    const settled = await deps.bridges.settleConnect({
      ownerSub: keycloakSub,
      agentId: input.agentId,
      teamId,
      dmChannelId: dm.channelId,
      slackUserId,
      insertEmailLink: state.state === "pairable",
    });
    if (!settled.ok) {
      if (settled.code === "opted-out")
        return refusal(
          "opted-out",
          "You disconnected this DM, so press Get started in it to connect again.",
        );
      const code = settled.code;
      return refusal(
        code,
        code === "linked-to-another-account"
          ? "This Slack account is linked to another account, so it was left alone."
          : "This Slack account is linked in another Slack workspace, so it was left alone.",
        { ...destination, link: "existing" },
      );
    }

    if (settled.linkCreated && settled.link.source === "email")
      deps.announceEmailLink(slackUserId, keycloakSub);

    /* UNIT_BOUNDARY_DESCRIPTION: everything from here on is a step after the
     * settlement committed, so each one reports rather than throws: a person
     * is told what exists now, and a greeting that did not go out is retried
     * by the next connect instead of the whole connect reading as a failure. */
    let helloPosted = false;
    try {
      const otherAgentsBound =
        (await deps.bridges.bindingsInConversation(teamId, dm.channelId))
          .length > 1;
      const helloToken = await deps.bridges.claimHello(
        input.agentId,
        teamId,
        dm.channelId,
        slackUserId,
      );
      if (helloToken) {
        const sent = await deps
          .postHello(
            input.agentId,
            dm.channelId,
            slackDmHello({
              agentName: agent.name,
              brandShort: deps.brandShort,
              webUrl: deps.webUrlOf(input.agentId),
              purpose: input.purpose,
              isDefault: settled.binding.isDefault,
              otherAgentsBound,
            }),
          )
          .catch(() => "unknown" as const);
        if (sent === "sent") {
          helloPosted = await deps.bridges.recordHello(
            input.agentId,
            teamId,
            dm.channelId,
            slackUserId,
            helloToken,
          );
        } else if (sent === "refused") {
          /* UNIT_BOUNDARY_DESCRIPTION: Slack refused, so nothing was posted
           * and the next connect may try again straight away. */
          await deps.bridges.releaseHello(
            input.agentId,
            teamId,
            dm.channelId,
            slackUserId,
            helloToken,
          );
        }
      }
    } catch (err) {
      getLogger().warn(
        { agentId: input.agentId, dmChannelId: dm.channelId, err },
        "slack.dm_bridge.greeting_failed",
      );
    }

    return {
      ok: true,
      ...destination,
      link: settled.linkCreated ? "created" : "existing",
      binding: settled.binding.created ? "created" : "existing",
      isDefault: settled.binding.isDefault,
      helloPosted,
    };
  }

  return {
    status: (keycloakSub) => status(keycloakSub),

    connect: (keycloakSub, input) => connect(keycloakSub, input),

    async ownsSlackAccount(keycloakSub, { teamId, slackUserId }) {
      if (!deps.slackConfigured || !deps.trustedWorkspaces.includes(teamId))
        return false;
      const proof = (async () => {
        /* UNIT_BOUNDARY_DESCRIPTION: the person closed their DM here, so no
         * mailbox match may stand in for their own confirmation. */
        if (await deps.bridges.optedOut(teamId, slackUserId)) return false;
        const [workspace] = (await searchableWorkspaces(teamId)).workspaces;
        if (!workspace) return false;
        const email = await deps.verifiedEmailOf(keycloakSub);
        if (!email) return false;
        return (await emailMatchIn(email, workspace))?.id === slackUserId;
      })();
      const timedOut = new Promise<false>((resolve) =>
        setTimeout(() => resolve(false), deps.proofTimeoutMs ?? 5_000).unref(),
      );
      return Promise.race([proof, timedOut]).catch(() => false);
    },

    async pairOnInbound({ teamId, dmChannelId, slackUserId, email }) {
      if (!deps.slackConfigured || !deps.trustedWorkspaces.includes(teamId))
        return null;
      const owner =
        (await deps.linkedOwnerOf(slackUserId)) ??
        (email ? await deps.ownerByEmail(email).catch(() => null) : null);
      if (!owner) return null;
      const agentId = await deps.assistantOf(owner);
      if (!agentId) return null;
      if (await deps.bridges.find(agentId, teamId, dmChannelId)) return null;
      const state = await status(owner, teamId);
      if (
        (state.state !== "linked" && state.state !== "pairable") ||
        state.slackUserId !== slackUserId
      )
        return null;
      const connected = await connect(owner, { agentId }, teamId);
      if (!connected.ok || connected.dmChannelId !== dmChannelId) {
        getLogger().warn(
          {
            agentId,
            dmChannelId,
            code: connected.ok ? "other-dm" : connected.code,
          },
          "slack.dm_bridge.inbound_pairing_refused",
        );
        return null;
      }
      return { agentId };
    },

    async disconnect(keycloakSub, input) {
      const agent = await deps.agentOf(input.agentId, keycloakSub);
      if (!agent) return refusal("agent-not-found", "That agent is not yours.");

      const records = (await deps.bridges.listForAgent(input.agentId)).filter(
        (record) =>
          record.ownerSub === keycloakSub && record.state !== "revoked",
      );
      let disconnected = 0;
      let threadsReleased = 0;
      let linksRemoved = 0;
      const incomplete: string[] = [];
      for (const record of records) {
        const released = await revoker.revoke(record);
        threadsReleased += released.threadsReleased;
        linksRemoved += released.linksRemoved;
        if (released.ok) disconnected += 1;
        else incomplete.push(record.dmChannelId);
      }
      return {
        ok: true,
        disconnected,
        threadsReleased,
        linksRemoved,
        incomplete,
      };
    },

    releaseInChat(input) {
      return revoker.releaseInChat(input);
    },

    pendingInChat(input) {
      return revoker.pendingInChat(input);
    },
  };
}
