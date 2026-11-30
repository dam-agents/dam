import { merge, mergeMap, timer, type Subscription } from "rxjs";
import { filter } from "rxjs/operators";
import {
  events$,
  ofType,
  EventType,
  type ApprovalRequested,
  type ApprovalResolved,
  type ApprovalRouteRaised,
  type ApprovalWaitChanged,
  type OwnerQuestionAsked,
  type OwnerQuestionClosed,
} from "../../../events.js";
import { getLogger } from "../../../core/logger.js";
import { formatError } from "../../../core/format-error.js";

// UNIT_BOUNDARY_DESCRIPTION: puts each Slack-turn request on its owner's Slack card at once, on the channels leader through channel RPC: a new `turn` request, and a request raised to the `turn` route; a `background` request, also one that got its route late, waits for the sweep, which places it after a minute while the owner is not active in the web UI. When the waits of a routed request change, the cards and the thread lines of its agent are drawn again; when a routed request settles, wherever and however, its items on every card settle. A sub-agent's question gets its card a minute after it was asked, while its owner is not active in the web UI, and its card settles when the question closes. A failure is logged and the next event goes on; the sweep repairs what a lost event missed.
export function startOwnerRequestCardsSaga(deps: {
  place: (approvalId: string) => Promise<unknown>;
  waitChanged: (approvalId: string) => Promise<unknown>;
  settle: (approvalId: string) => Promise<unknown>;
  placeQuestion: (runId: string) => Promise<unknown>;
  settleQuestion: (runId: string) => Promise<unknown>;
  questionDelayMs?: number;
}): Subscription {
  const placements = merge(
    events$().pipe(ofType<ApprovalRequested>(EventType.ApprovalRequested)),
    events$().pipe(ofType<ApprovalRouteRaised>(EventType.ApprovalRouteRaised)),
  ).pipe(
    filter((event) => event.ownerRoute === "turn"),
    mergeMap(async (event) => {
      await deps
        .place(event.approvalId)
        .catch((err: unknown) =>
          getLogger().warn(
            { approvalId: event.approvalId, error: formatError(err) },
            "owner_request.place_saga_failed",
          ),
        );
    }),
  );
  const waits = events$().pipe(
    ofType<ApprovalWaitChanged>(EventType.ApprovalWaitChanged),
    mergeMap(async (event) => {
      await deps
        .waitChanged(event.approvalId)
        .catch((err: unknown) =>
          getLogger().warn(
            { approvalId: event.approvalId, error: formatError(err) },
            "owner_request.wait_saga_failed",
          ),
        );
    }),
  );
  const settles = events$().pipe(
    ofType<ApprovalResolved>(EventType.ApprovalResolved),
    filter((event) => event.ownerRoute !== undefined),
    mergeMap(async (event) => {
      await deps
        .settle(event.approvalId)
        .catch((err: unknown) =>
          getLogger().warn(
            { approvalId: event.approvalId, error: formatError(err) },
            "owner_request.settle_saga_failed",
          ),
        );
    }),
  );
  const asked = events$().pipe(
    ofType<OwnerQuestionAsked>(EventType.OwnerQuestionAsked),
    mergeMap((event) =>
      timer(deps.questionDelayMs ?? 60_000).pipe(
        mergeMap(async () => {
          await deps
            .placeQuestion(event.runId)
            .catch((err: unknown) =>
              getLogger().warn(
                { runId: event.runId, error: formatError(err) },
                "owner_request.question_place_saga_failed",
              ),
            );
        }),
      ),
    ),
  );
  const closed = events$().pipe(
    ofType<OwnerQuestionClosed>(EventType.OwnerQuestionClosed),
    mergeMap(async (event) => {
      await deps
        .settleQuestion(event.runId)
        .catch((err: unknown) =>
          getLogger().warn(
            { runId: event.runId, error: formatError(err) },
            "owner_request.question_settle_saga_failed",
          ),
        );
    }),
  );
  return merge(placements, waits, settles, asked, closed).subscribe();
}
