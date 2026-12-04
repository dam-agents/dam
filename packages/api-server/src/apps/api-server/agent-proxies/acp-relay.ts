import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { agentServiceAddress } from "../../../modules/agents/infrastructure/k8s.js";
import type { AgentsRepository } from "../../../modules/agents/infrastructure/agents-repository.js";
import { isAgentWakeTimeoutError } from "../../../modules/agents/index.js";
import { createActivityStamper } from "./activity-stamper.js";
import { holdStartOf, readyOrAnswering } from "./ready-or-answering.js";
import { createRequestSpans, startHoldSpan } from "./relay-spans.js";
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
import { addUpgradeSecurityHeaders, type RelayActor } from "./upgrade.js";
import { keepAlive } from "./heartbeat.js";
import { emit, EventType } from "../../../events.js";
import { getLogger } from "../../../core/logger.js";
import type {
  FirePair,
  RunBoundary,
} from "../../../modules/harness-config/index.js";
import { prepareRunFrame } from "./saved-default.js";
import { stampSender } from "./sender-stamp.js";
import {
  createSendStallWatch,
  SEND_STALL_CLOSE_CODE,
  SEND_STALL_REASON,
} from "./send-stall.js";

const PENDING_BUFFER_MAX_BYTES = 1 * 1024 * 1024;

interface RelayParams {
  sessionId?: string;
  options?: { optionId: string; kind?: string }[];
  toolCall?: { toolCallId?: string; title?: string; rawInput?: unknown };
  _meta?: { platform?: { initiator?: string; harness?: unknown } };
}

function tryParse(data: unknown): JsonRpcFrame | null {
  try {
    return parseFrame(
      typeof data === "string" ? data : (data as Buffer).toString("utf-8"),
    );
  } catch {
    return null;
  }
}

export function sanitizeCloseCode(code: number): number {
  if (
    code === 1000 ||
    (code >= 1001 &&
      code <= 1014 &&
      code !== 1004 &&
      code !== 1005 &&
      code !== 1006)
  )
    return code;
  if (code >= 3000 && code <= 4999) return code;
  return 1011;
}

function sessionLoad(frame: unknown): string | null {
  if (typeof frame !== "object" || frame === null) return null;
  const method = (frame as { method?: unknown }).method;
  return method === "session/load" || method === "session/resume"
    ? method
    : null;
}

function connectUpstream(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on("open", () => resolve(ws));
    ws.on("error", (err) => {
      ws.close();
      reject(err);
    });
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the chat relay, between the socket a client opens
 * and the runtime's own. Once the runtime is open, every frame is forwarded and
 * the send queue of the socket it went to is watched: the relay closes both
 * sides with 1013 when a peer has read nothing for the whole stall window, so
 * a chat that stopped reading cannot grow this process's memory, and one that
 * lags loses nothing.
 */
export function createAcpRelay(
  namespace: string,
  repo: AgentsRepository,
  approvals: ApprovalsRelayService,
  presence: SessionPresence,
  firePair: FirePair,
  boundary?: RunBoundary,
) {
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  addUpgradeSecurityHeaders(wss);
  const stamper = createActivityStamper(repo);

  function handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    agentId: string,
    actor: RelayActor,
  ) {
    wss.handleUpgrade(req, socket, head, (client) => {
      client.on("error", () => {
        try {
          client.terminate();
        } catch {}
      });
      keepAlive(client);
      actor.opened(client);

      let agent: WebSocket | null = null;
      let overloaded = false;
      const closeOverloaded = (ws: WebSocket) => {
        try {
          ws.close(SEND_STALL_CLOSE_CODE, SEND_STALL_REASON);
        } catch {
          ws.terminate();
        }
      };
      const stall = createSendStallWatch(() => {
        overloaded = true;
        closeOverloaded(client);
        if (agent) closeOverloaded(agent);
      });

      const passive =
        new URL(req.url ?? "", "http://localhost").searchParams.get(
          "passive",
        ) === "1";

      let identity: { owner: string; agentId: string } | null = null;

      const email = actor.editor?.email ?? actor.email;
      const person = { sub: actor.sub, ...(email !== null && { email }) };

      const mirroredRows = new Map<string, string>();

      const unsubInjects = approvals.subscribeFrameInjects(agentId, (frame) => {
        if (overloaded || client.readyState !== WebSocket.OPEN) return;
        client.send(frame);
        stall.afterSend(client);
      });
      client.once("close", () => {
        unsubInjects();
        mirroredRows.clear();
      });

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

      function answeredForEditor(parsed: unknown): boolean {
        if (
          !actor.editor ||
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

      const release = passive ? () => {} : presence.acquire(agentId);
      client.once("close", release);

      const pending: {
        data: Buffer | ArrayBuffer | Buffer[];
        isBinary: boolean;
      }[] = [];
      let pendingBytes = 0;
      client.on("message", (data, isBinary) => {
        pendingBytes += (data as Buffer).byteLength ?? 0;
        if (pendingBytes > PENDING_BUFFER_MAX_BYTES) {
          try {
            client.close(1013, "buffer full");
          } catch {
            client.terminate();
          }
          return;
        }
        pending.push({ data: data as Buffer, isBinary });
      });

      let clientGone = false;
      const start = holdStartOf(repo.peekCached(agentId));
      const hold = startHoldSpan("acp", start);
      const requests = createRequestSpans("acp", sessionLoad, () =>
        hold.link(),
      );
      const heldSince = Date.now();
      client.once("close", () => {
        clientGone = true;
        pending.length = 0;
        hold.end("gone");
        requests.close();
      });

      const upstreamQuery = new URLSearchParams();
      if (passive) upstreamQuery.set("passive", "1");
      if (actor.editor) upstreamQuery.set("seen", "0");
      const upstreamUrl = `ws://${agentServiceAddress(agentId, namespace)}/api/acp${
        upstreamQuery.size > 0 ? `?${upstreamQuery.toString()}` : ""
      }`;

      repo
        .resolveIdentity(agentId)
        .then((resolved) => {
          if (!resolved) {
            client.close(1011, "instance not found");
            throw new Error("instance not found");
          }
          identity = resolved;
        })
        .then(async () => {
          if (passive) {
            if (!(await repo.isReady(agentId))) {
              hold.end("refused");
              client.close(1011, "agent not ready");
              throw new Error("agent not ready");
            }
            hold.end("ready");
            return;
          }
          hold.end(
            await readyOrAnswering(
              repo,
              agentId,
              repo.ensureReady(agentId),
              `http://${agentServiceAddress(agentId, namespace)}/healthz`,
              () => clientGone,
              start,
            ),
          );
        })
        .then(() => connectUpstream(upstreamUrl))
        .then((upstream) => {
          if (clientGone) {
            upstream.close(1000, "client gone");
            return;
          }
          actor.attached();
          agent = upstream;

          let held: Promise<void> | null = null;
          let queuedMs = Date.now() - heldSince;
          const send = (
            data: Buffer | ArrayBuffer | Buffer[] | string,
            isBinary: boolean,
          ): boolean => {
            if (overloaded || upstream.readyState !== WebSocket.OPEN)
              return false;
            upstream.send(data, { binary: isBinary });
            stall.afterSend(upstream);
            if (
              !isBinary &&
              (typeof data === "string" || Buffer.isBuffer(data))
            )
              requests.sent(data, queuedMs);
            return true;
          };
          const forward = (
            data: Buffer | ArrayBuffer | Buffer[] | string,
            isBinary: boolean,
            parsed: unknown,
            after?: () => void,
          ) => {
            const filled = prepareRunFrame(
              parsed,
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
            if (!filled && !held) {
              if (send(data, isBinary)) after?.();
              return;
            }
            const before = held ?? Promise.resolve();
            const sent = before
              .then(async () => {
                const frame = await filled;
                if (send(frame ? JSON.stringify(frame) : data, isBinary))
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
          };

          for (const msg of pending) {
            const parsed = tryParse(msg.data);
            if (answeredForEditor(parsed)) continue;
            if (parsed !== null) trackIfPrompt(parsed);
            const stamped = stampSender(parsed, person);
            forward(
              stamped ? JSON.stringify(stamped) : msg.data,
              msg.isBinary,
              stamped ?? parsed,
            );
          }
          pending.length = 0;
          queuedMs = 0;

          client.removeAllListeners("message");
          client.on("message", (data, isBinary) => {
            if (upstream.readyState !== WebSocket.OPEN) return;

            const parsed = tryParse(data);
            if (answeredForEditor(parsed)) return;
            if (parsed !== null) trackIfPrompt(parsed);

            if (!passive) stamper.bump(agentId);

            const stamped = stampSender(parsed, person);
            forward(
              stamped ? JSON.stringify(stamped) : data,
              isBinary,
              stamped ?? parsed,
              isResponse(parsed)
                ? () => mirrorPermissionResponse(parsed)
                : undefined,
            );
          });

          upstream.on("message", (data, isBinary) => {
            if (overloaded || client.readyState !== WebSocket.OPEN) return;

            if (isBinary) {
              client.send(data, { binary: true });
              stall.afterSend(client);
              return;
            }

            requests.answered(data as Buffer);
            const parsed = tryParse(data);
            client.send(data, { binary: false });
            stall.afterSend(client);
            if (
              isRequest<RelayParams>(parsed) &&
              parsed.method === "session/request_permission"
            )
              mirrorPermissionRequest(parsed);
          });

          upstream.on("close", (code, reason) => {
            if (client.readyState !== WebSocket.OPEN) return;
            try {
              client.close(sanitizeCloseCode(code), reason.toString());
            } catch {
              client.terminate();
            }
          });

          upstream.on("error", () => {
            if (client.readyState !== WebSocket.OPEN) return;
            try {
              client.close(1011, "upstream error");
            } catch {
              client.terminate();
            }
          });

          client.on("close", () => {
            if (upstream.readyState === WebSocket.OPEN) {
              upstream.close();
            }
          });
        })
        .catch((err: unknown) => {
          hold.end("failed", err);
          if (client.readyState !== WebSocket.OPEN) return;
          try {
            const reason = isAgentWakeTimeoutError(err)
              ? `agent not ready: ${err.failure.kind}`
              : "failed to connect to agent";
            client.close(1011, reason);
          } catch {}
        });
    });
  }

  return {
    handleUpgrade,
    close() {
      for (const client of wss.clients) {
        try {
          client.close(1001, "server shutting down");
        } catch {
          client.terminate();
        }
      }
    },
  };
}
