import {
  recordedOptionsOf,
  recordedToolOf,
  type HeldPromptEnd,
} from "api-server-api";
import type { RedisBus } from "../../../core/redis-bus.js";
import { securityLog } from "../../../core/security-log.js";
import { emit, EventType } from "../../../events.js";
import type { ApprovalsRepository } from "../infrastructure/approvals-repository.js";
import { pickOptionId } from "../infrastructure/wrapper-response-frames.js";
import type {
  ApprovalsRelayService,
  SlackTurnOfPrompt,
} from "./approvals-relay-service.js";
import { type TurnReleases, waitForVerdict } from "./held-verdict.js";

export type HeldPromptOutcome =
  | { end: "answered"; optionId: string | null }
  | { end: "expired" | "disconnected" | HeldPromptEnd };

export interface HeldPromptRequest {
  agentId: string;
  ownerSub: string;
  sessionId: string;
  rpcId: number | string;
  toolCall: unknown;
  options: unknown;
  slackTurn: SlackTurnOfPrompt;
  signal?: AbortSignal;
  stop?: AbortSignal;
  decidedAt?: number;
}

export interface HeldPrompts {
  hold(request: HeldPromptRequest): Promise<HeldPromptOutcome | null>;
}

const END_REASONS: Record<"expired" | HeldPromptEnd, string> = {
  expired: "owner-did-not-answer",
  stopped: "stopped",
  released: "released",
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: holds a harness's permission prompt of an
 * addressed Slack turn for its owner. The prompt becomes an approval on the
 * `turn` route under the id the runtime reports it by, so the owner's turn
 * card shows it and the runtime's own report of the end settles the same
 * record; it expires after the hold window. An approval that a web viewer's
 * client recorded first with no route gets the `turn` route and that expiry
 * too, and the raise is announced, so its row goes on the turn card at once.
 * The wait ends when the owner
 * answers, which gives the option of the verdict; when the hold window ends,
 * which expires the approval; when the turn is stopped (`stop`); when the
 * person who asked presses "Don't wait" for this turn's Session, also a press
 * that came after the caller decided to hold (`decidedAt`) but before the
 * wait began; or when the
 * prompt's request ends on the connection (`signal`) while the turn was not
 * stopped. A stop and "Don't wait" expire the approval with that reason,
 * because the harness takes one answer, so a later answer could no longer
 * reach it. A closed connection leaves the approval pending: the runtime
 * keeps the prompt and waits for it itself, so the owner's answer still
 * reaches the harness. Null when the prompt could not be recorded, so the
 * caller refuses it as before.
 */
export function createHeldPrompts(deps: {
  relay: Pick<ApprovalsRelayService, "recordAcpNativePending">;
  repo: Pick<ApprovalsRepository, "getPending" | "expirePending">;
  bus: RedisBus;
  releases: TurnReleases;
  holdSeconds: number;
}): HeldPrompts {
  function log(
    request: HeldPromptRequest,
    rowId: string,
    toolName: string,
    end: "hold" | "expired" | HeldPromptEnd,
  ): void {
    securityLog(end === "hold" ? "info" : "warn", "approval.slack_hold", {
      category: "approval",
      actor: request.ownerSub,
      actorKind: "agent",
      surface: "slack",
      agentId: request.agentId,
      decision:
        end === "hold" ? "hold" : end === "expired" ? "expired" : "deny",
      correlationId: rowId,
      reason: end === "hold" ? "addressed-slack-turn" : END_REASONS[end],
      detail: { toolName, sessionId: request.sessionId, route: "turn" },
    });
  }

  function expired(request: HeldPromptRequest, rowId: string): void {
    emit({
      type: EventType.ApprovalResolved,
      approvalId: rowId,
      agentId: request.agentId,
      ownerSub: request.ownerSub,
      resolution: "expired",
      ownerRoute: "turn",
    });
  }

  async function answered(rowId: string): Promise<HeldPromptOutcome | null> {
    const row = await deps.repo.getPending(rowId).catch(() => null);
    if (
      row?.status !== "resolved" ||
      row.verdict === null ||
      row.payload.kind !== "acp_native"
    )
      return null;
    return {
      end: "answered",
      optionId: pickOptionId(row.payload.options ?? [], row.verdict, {
        idsWhole: row.payload.optionsWhole === true,
      }),
    };
  }

  return {
    async hold(request) {
      const toolCall = (request.toolCall ?? undefined) as
        | { title?: unknown; toolCallId?: unknown; rawInput?: unknown }
        | undefined;
      const { toolName, toolCallId } = recordedToolOf(toolCall);
      const expiresAt = new Date(Date.now() + deps.holdSeconds * 1000);
      const rowId = await deps.relay.recordAcpNativePending({
        agentId: request.agentId,
        sessionId: request.sessionId,
        rpcId: request.rpcId,
        ownerSub: request.ownerSub,
        toolName,
        ...(toolCallId !== undefined && { toolCallId }),
        args: toolCall?.rawInput,
        idsWhole: true,
        options: recordedOptionsOf(request.options),
        expiresAt,
        ownerRoute: "turn",
        slackTurn: request.slackTurn,
      });
      if (!rowId) return null;
      const current = await deps.repo.getPending(rowId).catch(() => null);
      if (current?.status === "expired") return { end: "expired" };
      log(request, rowId, toolName, "hold");
      const ends = [request.signal, request.stop].filter(
        (signal): signal is AbortSignal => signal !== undefined,
      );
      const settled = await waitForVerdict(deps, rowId, {
        ...(ends.length > 0 && { signal: AbortSignal.any(ends) }),
        expiresAt,
        release: {
          agentId: request.agentId,
          sessionId: request.sessionId,
          ...(request.decidedAt !== undefined && {
            decidedAt: request.decidedAt,
          }),
        },
      });
      if (settled.reason === "hold-resolved") {
        const outcome = await answered(rowId);
        if (outcome) return outcome;
      }
      if (settled.reason === "hold-abandoned" && !request.stop?.aborted)
        return (await answered(rowId)) ?? { end: "disconnected" };
      if (
        settled.reason === "hold-abandoned" ||
        settled.reason === "hold-released"
      ) {
        const end: HeldPromptEnd =
          settled.reason === "hold-abandoned" ? "stopped" : "released";
        if (await deps.repo.expirePending(rowId, { ended: end })) {
          expired(request, rowId);
          log(request, rowId, toolName, end);
          return { end };
        }
        return (await answered(rowId)) ?? { end };
      }
      if (settled.reason === "hold-expired" && settled.flipped)
        expired(request, rowId);
      const late = await answered(rowId);
      if (late) return late;
      log(request, rowId, toolName, "expired");
      return { end: "expired" };
    },
  };
}
