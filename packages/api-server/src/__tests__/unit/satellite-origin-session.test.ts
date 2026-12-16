import { describe, expect, it } from "vitest";
import { registerSatelliteTools } from "../../modules/satellites/mcp-tools.js";
import { createOutcomeDelivery } from "../../modules/satellites/services/outcome-delivery.js";
import type { JobRow } from "../../modules/satellites/domain/types.js";

/**
 * TEST_OVERVIEW: A satellite Job's outcome goes back to the Session whose call
 * started it (#7611), instead of a new Session repeating that Session's work.
 * The api-server's half: a call records its Session on the Job, and delivery
 * writes one turn per Session, naming it. Jobs with no Session, such as those
 * started before this change, share a turn that names none.
 */

function job(sequence: number, sessionId: string | null): JobRow {
  return {
    owner: "alice",
    satellite: "gpu-box",
    sequence,
    agentId: "agent-1",
    sessionId,
    tool: "run",
    args: {},
    status: "done",
    isError: false,
    exitCode: 0,
    output: "",
    images: [],
    truncated: false,
    reason: null,
    cancelRequested: false,
    cancelSentAt: null,
    deliveredAt: null,
    wokeAt: null,
    awaitedUntil: null,
    startedAt: null,
    endedAt: null,
    createdAt: new Date(),
  };
}

async function startedSession(
  callerSessionId: () => Promise<string | null>,
): Promise<unknown> {
  let session: unknown;
  let handler: ((args: unknown) => Promise<unknown>) | undefined;
  registerSatelliteTools(
    {
      registerTool: (_n: string, _c: unknown, h: typeof handler) =>
        (handler = h),
      tool: () => {},
    } as never,
    {
      ops: {
        start: async (...args: unknown[]) => {
          session = args[4];
          return { ref: "gpu-box#7", sequence: 7, status: "queued" };
        },
        wait: async () => ({ status: "running" }),
      } as never,
      agentId: "agent-1",
      callerSessionId,
      satellites: [
        {
          name: "gpu-box",
          kind: "tools",
          tools: [{ name: "run", inputSchema: { type: "object" } }],
        } as never,
      ],
      waitDeadlineMs: 1000,
    },
  );
  await handler!({});
  return session;
}

describe("a call records the Session it came from", () => {
  it("starts the Job with the caller's Session", async () => {
    expect(await startedSession(async () => "session-a")).toBe("session-a");
  });

  // TEST_SCENARIO: the Session only decides where the outcome lands, so a failed lookup starts the Job with none rather than failing the call.
  it("still starts the Job when the lookup fails", async () => {
    expect(
      await startedSession(async () => {
        throw new Error("runtime unreachable");
      }),
    ).toBeNull();
  });
});

function delivery(claimed: JobRow[], failFor?: string) {
  const turns: Record<string, unknown>[] = [];
  const released: number[] = [];
  const deliver = createOutcomeDelivery({
    pairFields: async () => ({}),
    repo: {
      claimUndeliveredOutcomes: async () => claimed,
      releaseOutcomes: async (_o: string, _s: string, seqs: number[]) => {
        released.push(...seqs);
      },
      markWoken: async () => {},
    } as never,
    bump: async (_agentId, events) => {
      for (const { payload } of events) {
        const turn = payload as Record<string, unknown>;
        if (failFor && turn.sessionId === failFor)
          throw new Error("outbox down");
        turns.push(turn);
      }
      return 1;
    },
    enqueue: async () => {},
    wakeUnlessStopped: async () => true,
    spillLog: async () => null,
    log: () => {},
  });
  return { deliver, turns, released };
}

describe("delivering outcomes to the Sessions that started them", () => {
  it("writes one turn per Session, and one naming none for the rest", async () => {
    const { deliver, turns } = delivery([
      job(1, "session-a"),
      job(2, null),
      job(3, "session-a"),
      job(4, "session-b"),
    ]);
    await deliver("agent-1");
    expect(turns.map((t) => [t.sessionId, t.refs])).toEqual([
      ["session-a", ["gpu-box#1", "gpu-box#3"]],
      [undefined, ["gpu-box#2"]],
      ["session-b", ["gpu-box#4"]],
    ]);
  });

  // TEST_SCENARIO: a turn that cannot be written gives back only its own claim, so the next tick tells it again while the other Session's turn stays told.
  it("releases only the Jobs of a turn that failed", async () => {
    const { deliver, turns, released } = delivery(
      [job(1, "session-a"), job(2, "session-b")],
      "session-a",
    );
    await deliver("agent-1");
    expect(turns.map((t) => t.sessionId)).toEqual(["session-b"]);
    expect(released).toEqual([1]);
  });
});
