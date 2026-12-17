import {
  type PlatformCatchUpMeta,
  platformCatchUpMetaSchema,
  platformClippedReplayMetaSchema,
  platformQueueMetaSchema,
  type PlatformReplayTurnMeta,
  platformReplayTurnMetaSchema,
  platformRunStartsMetaSchema,
  type PlatformSenderEntry,
  platformSendersMetaSchema,
  platformSupersededMetaSchema,
  platformUndeliveredMetaSchema,
  type PlatformUndeliveredPrompt,
  type PlatformVerdict,
  platformVerdictsMetaSchema,
  type QueuedPrompt,
} from "api-server-api";

import type { Message } from "../../../types.js";
import {
  appendInterruptedNotice,
  appendUndelivered,
  heldStillUndelivered,
  withWorkingReply,
} from "../../acp/session-projection.js";
import { projectLines } from "./project-lines.js";
import type { CachedLine, LineAddress } from "./session-cache.js";
import { SENDING_REASON } from "./undelivered-store.js";

export interface LoadAnswer {
  turn: PlatformReplayTurnMeta | null;
  undelivered: PlatformUndeliveredPrompt[];
  superseded: string[];
  runStarts: string[];
  queue: QueuedPrompt[] | null;
  senders: PlatformSenderEntry[];
  verdicts: PlatformVerdict[];
  clipped: { older?: string } | null;
  catchUp: PlatformCatchUpMeta | null;
}

interface LoadAnswerMeta {
  clipped?: unknown;
  turn?: unknown;
  undelivered?: unknown;
  superseded?: unknown;
  runStarts?: unknown;
  queue?: unknown;
  senders?: unknown;
  verdicts?: unknown;
  address?: unknown;
  epochChanged?: unknown;
  gap?: unknown;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What the runtime's answer to a `session/load`
 * says beside the replayed frames: the turn, the queue, the prompts it holds
 * as undelivered or superseded, who sent and decided what, the cursor to the
 * older history, and how a catch-up by Address went. A field that does not
 * parse reads as absent, so a newer or older runtime never breaks a load; a
 * queue that does not parse is null, since an empty queue says the Session
 * waits on nothing.
 */
export function readLoadAnswer(result: unknown): LoadAnswer {
  const platformMeta = (
    result as { _meta?: { platform?: LoadAnswerMeta } } | null
  )?._meta?.platform;
  const turn = platformReplayTurnMetaSchema.safeParse(platformMeta?.turn);
  const undelivered = platformUndeliveredMetaSchema.safeParse(
    platformMeta?.undelivered,
  );
  const superseded = platformSupersededMetaSchema.safeParse(
    platformMeta?.superseded,
  );
  const queue = platformQueueMetaSchema.safeParse(platformMeta?.queue ?? []);
  const senders = platformSendersMetaSchema.safeParse(
    platformMeta?.senders ?? [],
  );
  const verdicts = platformVerdictsMetaSchema.safeParse(
    platformMeta?.verdicts ?? [],
  );
  const clipped =
    platformMeta?.clipped === undefined
      ? null
      : platformClippedReplayMetaSchema.safeParse(platformMeta.clipped);
  const catchUp = platformCatchUpMetaSchema.safeParse({
    address: platformMeta?.address,
    epochChanged: platformMeta?.epochChanged,
    gap: platformMeta?.gap,
  });
  return {
    turn: turn.success ? turn.data : null,
    undelivered: undelivered.success ? undelivered.data : [],
    superseded: superseded.success ? superseded.data : [],
    runStarts: Array.isArray(platformMeta?.runStarts)
      ? platformMeta.runStarts.filter(
          (at): at is string =>
            platformRunStartsMetaSchema.element.safeParse(at).success,
        )
      : [],
    queue: queue.success ? queue.data : null,
    senders: senders.success ? senders.data : [],
    verdicts: verdicts.success ? verdicts.data : [],
    clipped: clipped?.success === true ? clipped.data : null,
    catchUp: catchUp.success ? catchUp.data : null,
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The lines a load leaves the client holding. The
 * replayed frames come after a marker for the older history the load did not
 * send; a catch-up that the runtime served from the client's Address adds
 * them to the whole lines the client held, and any other answer replaces
 * them, as after a rewind, which moves the Replay Log to a new Epoch.
 */
export function loadedLines(
  answer: LoadAnswer,
  replayed: readonly CachedLine[],
  base: { lines: readonly CachedLine[]; address: LineAddress } | null,
): { updates: CachedLine[]; lines: CachedLine[] } {
  const updates: CachedLine[] =
    answer.clipped === null
      ? [...replayed]
      : [
          {
            update: {
              sessionUpdate: "platform_clipped_replay",
              ...(answer.clipped.older !== undefined
                ? { older: answer.clipped.older }
                : {}),
            },
            frame: {},
          },
          ...replayed,
        ];
  const caughtUp =
    base !== null &&
    answer.catchUp !== null &&
    answer.catchUp.epochChanged !== true &&
    answer.catchUp.gap !== true;
  return { updates, lines: caughtUp ? [...base.lines, ...updates] : updates };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The conversation a load draws from its lines: the
 * projection, a working reply for a turn still running, the prompts the
 * runtime or this browser holds as not delivered, and the notice of a turn a
 * restart cut off. `held` is what is left of the browser's own Send Records
 * once the replay and the runtime's answer account for the rest; the caller
 * forgets every other record. A page of older history draws only its
 * projection.
 */
export function loadedConversation(
  lines: readonly CachedLine[],
  answer: LoadAnswer,
  opts: { page: boolean; recorded: readonly PlatformUndeliveredPrompt[] },
): { messages: Message[]; held: PlatformUndeliveredPrompt[] } {
  const turnInFlight = answer.turn?.inFlight === true;
  const settled = projectLines(lines, {
    turnInFlight,
    superseded: answer.superseded,
  });
  const known = new Set<string | null>([
    ...(answer.queue ?? []).map((q) => q.promptId),
    ...answer.undelivered.map((u) => u.id),
  ]);
  const held = heldStillUndelivered(
    [...opts.recorded],
    settled,
    answer.superseded,
  ).filter((r) => !known.has(r.id));
  const messages = appendInterruptedNotice(
    appendUndelivered(
      opts.page ? settled : withWorkingReply(settled, turnInFlight),
      [
        ...answer.undelivered,
        ...held.filter((r) => r.reason !== SENDING_REASON),
      ],
    ),
    answer.turn ?? undefined,
  );
  return { messages, held };
}
