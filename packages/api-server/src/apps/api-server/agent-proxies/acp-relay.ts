import type { IncomingMessage } from "node:http";
import { agentServiceAddress } from "../../../modules/agents/infrastructure/k8s.js";
import type { AgentsRepository } from "../../../modules/agents/infrastructure/agents-repository.js";
import { isAgentWakeTimeoutError } from "../../../modules/agents/index.js";
import { createActivityStamper } from "./activity-stamper.js";
import type { ApprovalsRelayService } from "../../../modules/approvals/compose.js";
import {
  acpNativeRowId,
  isRequest,
  isResponse,
  parseFrame,
  recordedOptionsOf,
  recordedToolOf,
  type JsonRpcFrame,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "api-server-api";
import type { SessionPresence } from "./session-presence.js";
import { emit, EventType } from "../../../events.js";
import { getLogger } from "../../../core/logger.js";
import type {
  FirePair,
  RunBoundary,
} from "../../../modules/harness-config/index.js";
import { prepareRunFrame, sessionNewHarness } from "./saved-default.js";
import { refusedPageConversationStart } from "./page-conversation-start.js";
import { stampSender } from "./sender-stamp.js";
import {
  createWakeGatedRelay,
  sanitizeCloseCode,
  type WakeGatedRelay,
} from "./wake-gated-relay.js";

interface RelayParams {
  sessionId?: string;
  options?: { optionId: string; kind?: string }[];
  toolCall?: { toolCallId?: string; title?: string; rawInput?: unknown };
  _meta?: { platform?: { initiator?: string; harness?: unknown } };
}

const INVALID_PARAMS = -32602;

const PAGE_CONVERSATION_REFUSAL =
  "only the agent's owner may start a page's conversation, under their own key";

interface StartRefusal {
  id: string | number | null;
  message: string;
}

function tryParse(data: Buffer): JsonRpcFrame | null {
  try {
    return parseFrame(data.toString("utf-8"));
  } catch {
    return null;
  }
}

function isPassive(req: IncomingMessage): boolean {
  return (
    new URL(req.url ?? "", "http://localhost").searchParams.get("passive") ===
    "1"
  );
}

function sessionLoad(frame: unknown): string | null {
  if (typeof frame !== "object" || frame === null) return null;
  const method = (frame as { method?: unknown }).method;
  return method === "session/load" || method === "session/resume"
    ? method
    : null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the chat relay, between the socket a client opens
 * and the runtime's own. It runs on `wake-gated-relay` for socket lifecycle,
 * wake-gating, pending buffering, and send-queue backpressure, and layers ACP
 * frame handling on top: sender stamping, saved-default filling, refusing a
 * Session that the person signed in may not start, keeping read state the
 * owner's, and permission mirroring.
 */
export function createAcpRelay(
  namespace: string,
  repo: AgentsRepository,
  approvals: ApprovalsRelayService,
  presence: SessionPresence,
  firePair: FirePair,
  boundary?: RunBoundary,
  /* UNIT_BOUNDARY_DESCRIPTION: why the agent may not start a session on a harness, as a Restricted Agent may not on one not offered to it; undefined when it may. */
  harnessRefusal?: (
    agentId: string,
    harness: string,
  ) => Promise<string | undefined>,
): WakeGatedRelay {
  const stamper = createActivityStamper(repo);

  return createWakeGatedRelay({
    name: "acp",
    repo,
    upstreamBase: (agentId) =>
      `ws://${agentServiceAddress(agentId, namespace)}`,
    upstreamPath: (_agentId, req, actor) => {
      const query = new URLSearchParams();
      if (isPassive(req)) query.set("passive", "1");
      if (!actor.marksSeen) query.set("seen", "0");
      return `/api/acp${query.size > 0 ? `?${query.toString()}` : ""}`;
    },
    ensureReady: (agentId, req) =>
      isPassive(req) ? null : repo.ensureReady(agentId),
    refuse: async () => null,
    holdPresence: (req) =>
      isPassive(req) ? { when: "none" } : { when: "connect", port: presence },
    activity: null,
    watchedRequest: sessionLoad,
    closeOnWakeFailure: (err) =>
      isAgentWakeTimeoutError(err)
        ? `agent not ready: ${err.failure.kind}`
        : "failed to connect to agent",
    closeOnClientGone: { code: 1000, reason: "client gone" },
    closeOnUpstreamClose: (code, reason) => ({
      code: sanitizeCloseCode(code),
      reason: reason.toString(),
    }),
    closeOnUpstreamError: (_err, opened) =>
      opened ? "upstream error" : "failed to connect to agent",
    onConnection: ({ client, agentId, req, actor, sendToClient }) => {
      const passive = isPassive(req);
      let identity: { owner: string; agentId: string } | null = null;
      const email = actor.email;
      const person = { sub: actor.sub, ...(email !== null && { email }) };
      const mirroredRows = new Map<string, string>();
      const unsubInjects = approvals.subscribeFrameInjects(agentId, (frame) => {
        sendToClient(frame, false);
      });
      let held: Promise<void> | null = null;

      function mirrorPermissionRequest(msg: JsonRpcRequest<RelayParams>): void {
        const params = msg.params;
        const sessionId = params?.sessionId;
        if (!params || !sessionId || !identity) return;
        const tc = params.toolCall ?? {};
        const { toolName, toolCallId } = recordedToolOf(tc);
        const options = recordedOptionsOf(params.options);
        const key = String(msg.id);
        mirroredRows.set(
          key,
          acpNativeRowId(identity.agentId, sessionId, msg.id),
        );
        approvals
          .recordAcpNativePending({
            agentId: identity.agentId,
            sessionId,
            rpcId: msg.id,
            ownerSub: identity.owner,
            toolName,
            ...(toolCallId !== undefined && { toolCallId }),
            args: tc.rawInput,
            idsWhole: true,
            options,
          })
          .then((recorded) => {
            if (!recorded) mirroredRows.delete(key);
          })
          .catch(() => mirroredRows.delete(key));
      }

      function trackIfPrompt(parsed: unknown): void {
        if (
          !isRequest<RelayParams>(parsed) ||
          parsed.method !== "session/prompt"
        )
          return;
        if (
          actor.surface === "ui" &&
          parsed.params?._meta?.platform?.initiator === "system"
        )
          return;
        const harness = parsed.params?._meta?.platform?.harness;
        emit({
          type: EventType.SessionTurnRelayed,
          agentId,
          actorSub: actor.sub,
          surface: actor.surface,
          ...(typeof harness === "string" && { harness }),
        });
      }

      /* UNIT_BOUNDARY_DESCRIPTION: answers a mark-seen itself when the socket's views leave read state the owner's, so it never reaches the runtime. */
      function answeredWithoutMarking(parsed: unknown): boolean {
        if (
          actor.marksSeen ||
          !isRequest(parsed) ||
          parsed.method !== "platform/markSeen"
        )
          return false;
        client.send(
          JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: {} }),
        );
        return true;
      }

      function mirrorPermissionResponse(msg: JsonRpcResponse): void {
        if (typeof msg.id !== "string" && typeof msg.id !== "number") return;
        const key = String(msg.id);
        const rowId = mirroredRows.get(key);
        const result = msg.result as
          { outcome?: { outcome?: unknown; optionId?: unknown } } | undefined;
        if (!rowId || typeof result?.outcome?.outcome !== "string") return;
        approvals
          .resolveAcpNativeFromInSession(rowId, result.outcome, {
            decidedBy: actor.sub,
          })
          .then(() => mirroredRows.delete(key))
          .catch(() => {});
      }

      function startRefusal(
        frame: unknown,
      ): Promise<StartRefusal | null> | null {
        const page = refusedPageConversationStart(
          frame,
          actor.sub,
          identity?.owner ?? null,
        );
        if (page)
          return Promise.resolve({
            id: page.id,
            message: PAGE_CONVERSATION_REFUSAL,
          });
        const started = harnessRefusal ? sessionNewHarness(frame) : null;
        if (!started) return null;
        return harnessRefusal!(agentId, started.harness).then(
          (message) =>
            message === undefined ? null : { id: started.id, message },
          (err: unknown) => {
            getLogger().warn(
              { err, agentId },
              "acp relay: harness check failed",
            );
            return null;
          },
        );
      }

      return {
        refuse: async () => {
          const resolved = await repo.resolveIdentity(agentId);
          if (!resolved) {
            client.close(1011, "instance not found");
            throw new Error("instance not found");
          }
          identity = resolved;
          if (passive && !(await repo.isReady(agentId)))
            return "agent not ready";
          return null;
        },
        onClientMessage: (data, isBinary, live, send) => {
          const parsed = tryParse(data);
          if (answeredWithoutMarking(parsed)) return;
          if (parsed !== null) trackIfPrompt(parsed);
          if (live && !passive) stamper.bump(agentId);

          const stamped = stampSender(parsed, person);
          const payload = stamped ? JSON.stringify(stamped) : data;
          const after =
            live && isResponse(parsed)
              ? () => mirrorPermissionResponse(parsed)
              : undefined;
          const refused = startRefusal(stamped ?? parsed);
          const filled = prepareRunFrame(
            stamped ?? parsed,
            agentId,
            firePair,
            boundary,
          )?.catch((err: unknown) => {
            getLogger().warn(
              { err, agentId },
              "acp relay: saved default lookup failed",
            );
            return null;
          });
          if (!filled && !held && !refused) {
            if (send(payload, isBinary)) after?.();
            return;
          }
          const before = held ?? Promise.resolve();
          const sent = before
            .then(async () => {
              const refusal = await refused;
              if (refusal) {
                sendToClient(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id: refusal.id,
                    error: { code: INVALID_PARAMS, message: refusal.message },
                  }),
                );
                return;
              }
              const frame = await filled;
              if (send(frame ? JSON.stringify(frame) : payload, isBinary))
                after?.();
            })
            .catch((err: unknown) => {
              getLogger().warn(
                { err, agentId },
                "acp relay: a held frame could not be sent",
              );
            });
          held = sent;
          void sent.then(() => {
            if (held === sent) held = null;
          });
        },
        onUpstreamMessage: (data, isBinary) => {
          if (isBinary) return;
          const parsed = tryParse(data);
          if (
            isRequest<RelayParams>(parsed) &&
            parsed.method === "session/request_permission"
          )
            mirrorPermissionRequest(parsed);
        },
        onClose: () => {
          unsubInjects();
          mirroredRows.clear();
        },
      };
    },
  });
}
