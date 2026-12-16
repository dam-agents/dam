import { createHash, randomUUID } from "node:crypto";
import type { ApprovalsRepository } from "../infrastructure/approvals-repository.js";
import { securityLog } from "../../../core/security-log.js";
import { emit, EventType } from "../../../events.js";

export const OUTSIDE_POST_REQUESTS_PENDING_MAX = 10;

export const OUTSIDE_POST_TEXT_MAX = 12_000;

export const OUTSIDE_POST_APPROVAL_WINDOW_SECONDS = 24 * 60 * 60;

export interface OutsidePostRequest {
  conversationId: string;
  teamId: string;
  label?: string;
  text: string;
}

export type OutsidePostRequested =
  | { kind: "filed"; approvalId: string; joined: boolean; expiresAt: Date }
  | { kind: "too-many" }
  | { kind: "too-long" };

export interface OutsidePostRequests {
  request(input: OutsidePostRequest): Promise<OutsidePostRequested>;
  /* UNIT_BOUNDARY_DESCRIPTION: the conversation a waiting approval of this same text is for, or null. The post tool asks before each post, so a message that waits for the owner's answer is not posted into another conversation in the meantime. It ends with the approval: a denied or ended one no longer holds the text back. */
  waitingFor(text: string): Promise<{ conversationId: string } | null>;
}

function keyOf(conversationId: string, text: string): string {
  return createHash("sha256")
    .update(JSON.stringify([conversationId, text]))
    .digest("hex");
}

function sameWords(a: string, b: string): boolean {
  const fold = (text: string) => text.trim().replace(/\s+/g, " ");
  return fold(a) === fold(b);
}

// UNIT_BOUNDARY_DESCRIPTION: files an Agent's wish to post once into a Slack conversation it is not connected to, as an approval for its owner. Nothing is posted here: the approval keeps the exact text, and the platform posts it only when the owner answers approve once within `windowSeconds`. No call is held for it, because a call to the platform's own tools cannot wait that long and the run that asked may have ended. The approval takes the `background` route, so its owner also gets it as a card in their Slack DM when they have owner request cards on, like any request no turn waits for. The same post asked again joins the approval that waits. An Agent holds at most `OUTSIDE_POST_REQUESTS_PENDING_MAX` such approvals, so an unattended run cannot fill its owner's list.
export function createOutsidePostRequests(deps: {
  repo: Pick<
    ApprovalsRepository,
    "findActivePendingSlackPost" | "insertPending" | "listPendingForInstance"
  >;
  agentId: string;
  ownerSub: string;
  windowSeconds: number;
  now?: () => number;
}): OutsidePostRequests {
  const now = deps.now ?? Date.now;
  const waiting = async () =>
    (
      await deps.repo.listPendingForInstance(deps.agentId, {
        limit: 500,
        status: "pending",
      })
    ).filter(
      (row) =>
        row.type === "slack_post" &&
        row.agentId === deps.agentId &&
        row.expiresAt.getTime() > now(),
    );
  return {
    async waitingFor(text) {
      for (const row of await waiting()) {
        const { payload } = row;
        if (
          payload.kind === "slack_post" &&
          payload.text !== undefined &&
          sameWords(payload.text, text)
        )
          return { conversationId: payload.conversationId };
      }
      return null;
    },

    async request({ conversationId, teamId, label, text }) {
      if (text.length > OUTSIDE_POST_TEXT_MAX) return { kind: "too-long" };
      const key = keyOf(conversationId, text);
      const same = await deps.repo.findActivePendingSlackPost({
        agentId: deps.agentId,
        key,
      });
      if (same)
        return {
          kind: "filed",
          approvalId: same.id,
          joined: true,
          expiresAt: same.expiresAt,
        };
      if ((await waiting()).length >= OUTSIDE_POST_REQUESTS_PENDING_MAX)
        return { kind: "too-many" };
      const approvalId = randomUUID();
      const expiresAt = new Date(now() + deps.windowSeconds * 1000);
      await deps.repo.insertPending({
        id: approvalId,
        type: "slack_post",
        agentId: deps.agentId,
        ownerSub: deps.ownerSub,
        sessionId: null,
        payload: {
          kind: "slack_post",
          conversationId,
          teamId,
          ...(label ? { targetLabel: label } : {}),
          text,
          key,
        },
        expiresAt,
        ownerRoute: "background",
      });
      securityLog("info", "approval.outside_post_requested", {
        category: "approval",
        actor: deps.agentId,
        actorKind: "agent",
        surface: "slack",
        agentId: deps.agentId,
        correlationId: approvalId,
        detail: { conversationId, textLength: text.length },
      });
      emit({
        type: EventType.ApprovalRequested,
        approvalId,
        agentId: deps.agentId,
        ownerSub: deps.ownerSub,
        ownerRoute: "background",
      });
      return { kind: "filed", approvalId, joined: false, expiresAt };
    },
  };
}
