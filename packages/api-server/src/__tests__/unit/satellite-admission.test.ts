import { TRPCError } from "@trpc/server";
import type { Db } from "db";
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it, vi } from "vitest";
import {
  RESERVED_TOOL_NAMES,
  satelliteToolNameSchema,
  type SatelliteTool,
  type SatelliteView,
} from "api-server-api";
import { registerSatelliteTools } from "../../modules/satellites/mcp-tools.js";
import {
  admit,
  isOnline,
  OFFLINE_AFTER_MS,
} from "../../modules/satellites/domain/admission.js";
import type {
  JobRow,
  SatelliteRow,
} from "../../modules/satellites/domain/types.js";
import { createSatellitesRepository } from "../../modules/satellites/infrastructure/satellites-repository.js";
import { createSatelliteAgentOps } from "../../modules/satellites/services/agent-ops.js";
import { createSatelliteWorkerOps } from "../../modules/satellites/services/worker-ops.js";
import { composeSatellitesModule } from "../../modules/satellites/compose.js";
import {
  fakeBlobs,
  fakeRedis,
  fakeRedisBus,
  stubFileChannel,
} from "../helpers/satellite-fakes.js";

/**
 * TEST_OVERVIEW: Admission — whether a tool call becomes a Job at all. It is
 * deliberately all-or-nothing, because a call reports the Job as running and
 * that has to be true: a Job is accepted only when a worker will pick it up
 * within a poll interval, and anything else is refused with a reason the model
 * can act on. Admission now decides only what the platform can know from the
 * Snapshot — that the machine is there, is not shutting down, offers this tool
 * and has room. What the arguments mean, and whether this call needs a human,
 * are the machine's questions, so no spec here asserts on either.
 */

const NOW = new Date("2026-09-17T12:00:00Z");

function channelDeps() {
  return { redis: fakeRedis(), bus: fakeRedisBus(), blobs: fakeBlobs() };
}

const TOOLS: SatelliteTool[] = [
  { name: "run", inputSchema: { type: "object" } },
  { name: "train", inputSchema: { type: "object" }, maxConcurrent: 1 },
];

function satellite(patch: Partial<SatelliteRow> = {}): SatelliteRow {
  return {
    owner: "alice",
    name: "gpu-box",
    kind: "tools",
    filesWritable: false,
    description: null,
    host: "gpu-box.internal",
    maxConcurrent: 16,
    tools: TOOLS,
    draining: false,
    lastSeenAt: new Date(NOW.getTime() - 1000),
    incarnation: "11111111-1111-4111-8111-111111111111",
    createdAt: new Date(NOW.getTime() - 3_600_000),
    ...patch,
  };
}

describe("admission", () => {
  it("admits a call to a tool the satellite offers and reports its declared toolMax", () => {
    const runVerdict = admit(satellite(), "run", NOW);
    expect(runVerdict.ok).toBe(true);
    if (runVerdict.ok) {
      expect(runVerdict.tool.name).toBe("run");
      expect(runVerdict.toolMax).toBeNull();
    }

    const trainVerdict = admit(satellite(), "train", NOW);
    expect(trainVerdict.ok).toBe(true);
    if (trainVerdict.ok) {
      expect(trainVerdict.tool.name).toBe("train");
      expect(trainVerdict.toolMax).toBe(1);
    }
  });

  it("refuses a files satellite because it offers no tools", () => {
    const verdict = admit(satellite({ kind: "files", tools: [] }), "run", NOW);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.reason).toContain("files satellite");
  });

  it("refuses a tool the snapshot does not list, and says what it does offer", () => {
    const verdict = admit(satellite(), "rm", NOW);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.reason).toContain("run, train");
  });

  it("refuses while the satellite is offline rather than queueing", () => {
    const stale = satellite({
      lastSeenAt: new Date(NOW.getTime() - OFFLINE_AFTER_MS - 1),
    });
    const verdict = admit(stale, "run", NOW);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.reason).toContain("offline");
  });

  it("refuses while draining", () => {
    expect(admit(satellite({ draining: true }), "run", NOW).ok).toBe(false);
  });

  /**
   * TEST_SCENARIO: Draining is cleared only by a claim, so a machine that
   * drained and exited stays marked draining after it is gone. Once it is past
   * the offline window, the reason must say it is offline: "shutting down"
   * tells the model to wait for something that has already happened.
   */
  it("calls a machine that drained and left offline, not shutting down", () => {
    const gone = satellite({
      draining: true,
      lastSeenAt: new Date(NOW.getTime() - OFFLINE_AFTER_MS - 1),
    });
    const verdict = admit(gone, "run", NOW);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.reason).toContain("offline");
  });
});

describe("locked capacity admission on start", () => {
  function lockedInsertDb(opts: {
    lockedIncarnation?: string;
    total: number;
    forTool: number;
  }) {
    const queries: { sql: string; params: unknown[] }[] = [];
    const now = NOW.toISOString();
    const base = drizzle(async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes("for update"))
        return {
          rows: [[7, opts.lockedIncarnation ?? satellite().incarnation]],
        };
      if (sql.includes("count(*)"))
        return { rows: [[opts.total, opts.forTool]] };
      if (sql.startsWith("insert into"))
        return {
          rows: [
            [
              "alice",
              "gpu-box",
              7,
              "agent-1",
              params[4],
              "{}",
              "queued",
              false,
              null,
              null,
              [],
              false,
              null,
              false,
              null,
              null,
              null,
              null,
              null,
              null,
              null,
              null,
              now,
              now,
            ],
          ],
        };
      return { rows: [] };
    });
    const db = Object.assign(Object.create(base), {
      transaction: <T>(work: (tx: typeof base) => Promise<T>) => work(base),
    }) as unknown as Db;
    return { db, queries };
  }

  /**
   * TEST_SCENARIO: Capacity is counted once inside insertJob under the
   * registration row lock using SQL aggregate counts rather than a speculative
   * preflight activeJobs read or loading full live job rows into JS.
   */
  it("counts live jobs once in SQL under the registration lock without calling activeJobs", async () => {
    const { db, queries } = lockedInsertDb({ total: 1, forTool: 0 });
    const repo = createSatellitesRepository(db);
    const activeJobs = vi.fn(async () => []);
    const ops = createSatelliteAgentOps({
      repo: {
        ...repo,
        grantedSatellite: async () => satellite({ maxConcurrent: 2 }),
        activeJobs,
      } as never,
      ownerOf: async () => "alice",
      spillLog: async () => null,
      now: () => NOW,
    });

    const started = await ops.start("agent-1", "gpu-box", "train", {});
    expect(started).toMatchObject({
      ref: "gpu-box#7",
      satellite: "gpu-box",
      sequence: 7,
      status: "queued",
    });
    expect(activeJobs).not.toHaveBeenCalled();

    const countQuery = queries.find((q) => q.sql.includes("count(*)"));
    expect(countQuery).toBeDefined();
    expect(countQuery?.sql).toMatch(/count\(\*\)::int/i);
    expect(countQuery?.sql).toMatch(
      /\(count\(\*\) filter \(where "tool" = \$\d+\)\)::int/i,
    );
    expect(countQuery?.sql).toContain("not in");
    expect(countQuery?.params).toEqual([
      "train",
      "alice",
      "gpu-box",
      "done",
      "interrupted",
      "cancelled",
    ]);
  });

  /**
   * TEST_SCENARIO: Two starts racing for the last slot serialize on the
   * registration lock inside insertJob, so exactly one starts and the other is
   * refused at the satellite-wide cap.
   */
  it("admits exactly one of two simultaneous starts racing for the last slot", async () => {
    let liveTotal = 1;
    let sequence = 1;
    let chain = Promise.resolve();
    let releaseFirstLock!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      releaseFirstLock = resolve;
    });
    let entered = 0;

    const ops = createSatelliteAgentOps({
      repo: {
        grantedSatellite: async () => satellite({ maxConcurrent: 2 }),
        insertJob: async (input: {
          maxConcurrent: number;
          toolMax: number | null;
        }) => {
          const prev = chain;
          let unlock!: () => void;
          chain = new Promise<void>((resolve) => {
            unlock = resolve;
          });
          await prev;
          try {
            entered += 1;
            if (entered === 1) await firstEntered;
            if (liveTotal >= input.maxConcurrent)
              return { full: true as const, total: liveTotal, forTool: 0 };
            liveTotal += 1;
            sequence += 1;
            return { sequence } as JobRow;
          } finally {
            unlock();
          }
        },
      } as never,
      ownerOf: async () => "alice",
      spillLog: async () => null,
      now: () => NOW,
    });

    const first = ops.start("agent-1", "gpu-box", "run", {});
    const second = ops.start("agent-1", "gpu-box", "run", {});
    releaseFirstLock();

    const results = await Promise.allSettled([first, second]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      TRPCError,
    );
    expect((rejected[0] as PromiseRejectedResult).reason.message).toContain(
      "max 2",
    );
  });

  /**
   * TEST_SCENARIO: Because start() no longer performs a speculative preflight
   * activeJobs read, a slot that frees before the registration lock is acquired
   * admits the call instead of falsely refusing it.
   */
  it("admits a call when a slot frees before lock acquisition", async () => {
    const { db } = lockedInsertDb({ total: 1, forTool: 0 });
    const repo = createSatellitesRepository(db);
    const activeJobs = vi.fn(async () => {
      throw new Error("start must not read activeJobs before insertJob");
    });
    const ops = createSatelliteAgentOps({
      repo: {
        ...repo,
        grantedSatellite: async () => satellite({ maxConcurrent: 2 }),
        activeJobs,
      } as never,
      ownerOf: async () => "alice",
      spillLog: async () => null,
      now: () => NOW,
    });

    const started = await ops.start("agent-1", "gpu-box", "run", {});
    expect(started.sequence).toBe(7);
    expect(activeJobs).not.toHaveBeenCalled();
  });

  /**
   * TEST_SCENARIO: Under the registration lock, the satellite-wide cap refuses
   * any tool, while a per-tool cap refuses only that tool and lets other tools
   * start.
   */
  it("enforces satellite-wide and per-tool caps under the registration lock", async () => {
    const satFull = lockedInsertDb({ total: 2, forTool: 1 });
    const satFullOps = createSatelliteAgentOps({
      repo: {
        ...createSatellitesRepository(satFull.db),
        grantedSatellite: async () => satellite({ maxConcurrent: 2 }),
      } as never,
      ownerOf: async () => "alice",
      spillLog: async () => null,
      now: () => NOW,
    });
    await expect(
      satFullOps.start("agent-1", "gpu-box", "run", {}),
    ).rejects.toThrow("gpu-box is running 2 jobs (max 2)");
    expect(satFull.queries.some((q) => q.sql.startsWith("insert into"))).toBe(
      false,
    );

    const toolFull = lockedInsertDb({ total: 1, forTool: 1 });
    const toolFullOps = createSatelliteAgentOps({
      repo: {
        ...createSatellitesRepository(toolFull.db),
        grantedSatellite: async () => satellite({ maxConcurrent: 16 }),
      } as never,
      ownerOf: async () => "alice",
      spillLog: async () => null,
      now: () => NOW,
    });
    await expect(
      toolFullOps.start("agent-1", "gpu-box", "train", {}),
    ).rejects.toThrow("train already has 1 running (max 1)");
    expect(toolFull.queries.some((q) => q.sql.startsWith("insert into"))).toBe(
      false,
    );

    const otherTool = lockedInsertDb({ total: 1, forTool: 0 });
    const otherToolOps = createSatelliteAgentOps({
      repo: {
        ...createSatellitesRepository(otherTool.db),
        grantedSatellite: async () => satellite({ maxConcurrent: 16 }),
      } as never,
      ownerOf: async () => "alice",
      spillLog: async () => null,
      now: () => NOW,
    });
    await expect(
      otherToolOps.start("agent-1", "gpu-box", "run", {}),
    ).resolves.toMatchObject({ ref: "gpu-box#7", status: "queued" });
  });

  /**
   * TEST_SCENARIO: When the satellite registration is replaced before the lock
   * is taken, insertJob returns stale without counting or inserting, and start
   * rejects with CONFLICT.
   */
  it("returns CONFLICT without counting when registration changed before lock", async () => {
    const staleDb = lockedInsertDb({
      lockedIncarnation: "22222222-2222-4222-8222-222222222222",
      total: 0,
      forTool: 0,
    });
    const ops = createSatelliteAgentOps({
      repo: {
        ...createSatellitesRepository(staleDb.db),
        grantedSatellite: async () => satellite(),
      } as never,
      ownerOf: async () => "alice",
      spillLog: async () => null,
      now: () => NOW,
    });

    await expect(
      ops.start("agent-1", "gpu-box", "run", {}),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(staleDb.queries.some((q) => q.sql.includes("count(*)"))).toBe(false);
    expect(staleDb.queries.some((q) => q.sql.startsWith("insert into"))).toBe(
      false,
    );
  });
});

describe("online", () => {
  it("needs a heartbeat inside the window", () => {
    expect(isOnline(satellite(), NOW)).toBe(true);
    expect(isOnline(satellite({ lastSeenAt: null }), NOW)).toBe(false);
    expect(
      isOnline(
        satellite({ lastSeenAt: new Date(NOW.getTime() - OFFLINE_AFTER_MS) }),
        NOW,
      ),
    ).toBe(false);
  });
});

describe("draining", () => {
  it("survives a heartbeat, and ends when the machine claims again", async () => {
    const calls: string[] = [];
    const repo = {
      get: async () => satellite({ draining: true }),
      touch: async () => {
        calls.push("touch");
      },
      setDraining: async (_o: string, _n: string, value: boolean) => {
        calls.push(`setDraining:${value}`);
      },
      renewLeases: async () => {},
      claimQueued: async () => [],
      takeCancellations: async () => [],
    };
    const ops = createSatelliteWorkerOps({
      repo: repo as never,
      fileChannel: stubFileChannel(),
      maxConcurrentCeiling: 64,
      deliverOutcome: async () => {},
    });

    const incarnation = satellite().incarnation;
    await ops.heartbeat("alice", {
      satellite: "gpu-box",
      running: [],
      incarnation,
    });
    expect(
      calls,
      "a machine that is shutting down must not un-shut itself on its own beat",
    ).toEqual(["touch"]);

    await ops.claim("alice", {
      satellite: "gpu-box",
      capacity: 4,
      waitMs: 0,
      incarnation,
    });
    expect(
      calls,
      "but a draining worker stops claiming, so a claim means it is serving again",
    ).toContain("setDraining:false");

    await ops.drain("alice", "gpu-box", incarnation);
    expect(calls).toContain("setDraining:true");
  });
});

describe("revocation", () => {
  it("settles what has not started, tells the agent, and ends its file operations", async () => {
    const delivered: string[] = [];
    const stopped: { scope: unknown; reason: string }[] = [];
    const bus = fakeRedisBus();
    const composition = composeSatellitesModule({
      db: {} as never,
      redis: fakeRedis(),
      bus,
      blobs: fakeBlobs(),
      maxConcurrentCeiling: 64,
      ownerOf: async () => "alice",
      isAgentOwnedBy: async () => true,
      spillLog: async () => null,
      deliverOutcome: async ({ satellite, sequence }) => {
        delivered.push(`${satellite}#${sequence}`);
      },
    });
    (composition.repo as unknown as Record<string, unknown>).stopDispatch =
      async (scope: unknown, reason: string) => {
        stopped.push({ scope, reason });
        return [
          {
            owner: "alice",
            agentId: "agent-1",
            satellite: "gpu-box",
            sequence: 7,
          },
        ];
      };
    (composition.repo as unknown as Record<string, unknown>).revokeAgentGrants =
      async () => {};
    (composition.repo as unknown as Record<string, unknown>).grantedNames =
      async () => [{ owner: "alice", name: "gpu-box" }];

    await composition.onAgentDeleted("agent-1");

    expect(stopped[0]?.scope).toEqual({ agentId: "agent-1" });
    expect(delivered).toEqual(["gpu-box#7"]);
    expect(bus.published("satfile:end")).toHaveLength(1);
  });
});

describe("a cancel that races the worker's claim", () => {
  it("does not overwrite a job the worker started between the read and the write", async () => {
    const requested: number[] = [];
    let status = "queued";
    const composition = composeSatellitesModule({
      db: {} as never,
      ...channelDeps(),
      maxConcurrentCeiling: 64,
      ownerOf: async () => "alice",
      isAgentOwnedBy: async () => true,
      spillLog: async () => null,
      deliverOutcome: async () => {},
    });
    const repo = composition.repo as unknown as Record<string, unknown>;
    repo.get = async () => satellite();
    repo.getJob = async () => ({
      owner: "alice",
      satellite: "gpu-box",
      sequence: 7,
      agentId: "agent-1",
      status,
      cmd: ["./process.sh", "sales.db"],
    });
    repo.settle = async (
      _o: string,
      _n: string,
      _s: number,
      _patch: unknown,
      expect_: string | undefined,
    ) => {
      status = "running";
      return expect_ === undefined || expect_ === "running" ? {} : null;
    };
    repo.requestCancel = async (_o: string, _n: string, sequence: number) => {
      requested.push(sequence);
    };

    await composition.serviceFor("alice", "*").cancelJob("gpu-box", 7);

    expect(
      requested,
      "the row moved to running under the read, so the write must not land and the cancel becomes a request",
    ).toEqual([7]);
  });
});

describe("a job that finishes while its agent is waiting", () => {
  it("is claimed by the wait before the wake delivery can take it", async () => {
    const calls: string[] = [];
    let status = "running";
    const composition = composeSatellitesModule({
      db: {} as never,
      ...channelDeps(),
      maxConcurrentCeiling: 64,
      ownerOf: async () => "alice",
      isAgentOwnedBy: async () => true,
      spillLog: async () => null,
      deliverOutcome: async () => {},
    });
    const repo = composition.repo as unknown as Record<string, unknown>;
    repo.get = async () => satellite();
    repo.grantedSatellite = async () => satellite();
    repo.isGranted = async () => true;
    repo.markAwaited = async () => {
      calls.push("markAwaited");
      status = "done";
    };
    repo.getJob = async () => {
      calls.push("getJob");
      return {
        owner: "alice",
        satellite: "gpu-box",
        sequence: 7,
        agentId: "agent-1",
        status,
        cmd: ["./process.sh", "sales.db"],
        exitCode: 0,
        output: "",
        truncated: false,
        reason: null,
      };
    };
    repo.markSeen = async () => {
      calls.push("markSeen");
      return true;
    };

    await composition.agentOps.wait("agent-1", "gpu-box", 7, 0);

    expect(
      calls[0],
      "the lease must be taken before the first read, or the report path claims the outcome first",
    ).toBe("markAwaited");
  });
});

describe("a satellite's own tool names", () => {
  /**
   * TEST_SCENARIO: The platform registers wait, get and cancel beside a
   * Satellite's tools under the same scoped prefix. A Satellite offering one of
   * those would register a name the platform has already taken, and a duplicate
   * registration fails the whole MCP session — so one machine could take down an
   * Agent's entire tool surface. The name is refused when the machine connects,
   * where the error reaches the person who can rename it.
   */
  it("may not take a name the platform registers beside them", () => {
    for (const reserved of RESERVED_TOOL_NAMES)
      expect(
        satelliteToolNameSchema.safeParse(reserved).success,
        `${reserved} is the platform's own verb`,
      ).toBe(false);
    expect(satelliteToolNameSchema.safeParse("waiting").success).toBe(true);
    expect(satelliteToolNameSchema.safeParse("run").success).toBe(true);
  });
});

describe("a call that outlives its inline wait", () => {
  /**
   * TEST_SCENARIO: A tool call blocks for a while and then hands back a job
   * reference. By then the machine has usually claimed the Job, so the status
   * in the reference must be the one the wait read, not the one the Job was
   * inserted with: a model reading "queued" would think it never started.
   */
  it("reports the status the wait saw, not the one the job was inserted with", async () => {
    const handlers = new Map<string, (args: unknown) => Promise<unknown>>();
    const server = {
      registerTool: (
        n: string,
        _config: unknown,
        handler: (args: unknown) => Promise<unknown>,
      ) => handlers.set(n, handler),
      tool: () => {},
    };
    registerSatelliteTools(server as never, {
      ops: {
        start: async () => ({
          ref: "gpu-box#7",
          satellite: "gpu-box",
          sequence: 7,
          status: "queued",
        }),
        wait: async () => ({
          ref: "gpu-box#7",
          status: "running",
          isError: false,
          exitCode: null,
          output: null,
          outputPath: null,
          truncated: false,
          reason: null,
        }),
      } as never,
      agentId: "agent-1",
      satellites: [
        {
          name: "gpu-box",
          kind: "tools",
          filesWritable: false,
          description: null,
          host: null,
          online: true,
          draining: false,
          lastSeenAt: null,
          tools: [{ name: "run", inputSchema: { type: "object" } }],
          maxConcurrent: 16,
          activeJobs: 0,
          grantedAgentIds: [],
        },
      ],
      waitDeadlineMs: 1000,
    });
    const result = (await handlers.get("gpu_box__run")?.({
      cmd: ["./slow.sh"],
    })) as { content: { text: string }[] };
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      ref: "gpu-box#7",
      status: "running",
    });
  });
});

describe("the tool names the platform registers", () => {
  function registered(satellites: SatelliteView[]): string[] {
    const names: string[] = [];
    const server = {
      registerTool: (n: string) => names.push(n),
      tool: (n: string) => names.push(n),
    };
    registerSatelliteTools(server as never, {
      ops: {} as never,
      agentId: "agent-1",
      satellites,
      waitDeadlineMs: 1000,
    });
    return names;
  }

  function view(name: string, tools: string[]): SatelliteView {
    return {
      name,
      kind: "tools",
      filesWritable: false,
      description: null,
      host: null,
      online: true,
      draining: false,
      lastSeenAt: null,
      tools: tools.map((t) => ({ name: t, inputSchema: { type: "object" } })),
      maxConcurrent: 16,
      activeJobs: 0,
      grantedAgentIds: [],
    };
  }

  /**
   * TEST_SCENARIO: A tool name may itself hold the scope separator, so two
   * different Satellites can render the same registered name — `gpu` offering
   * `box__run` and `gpu--box` offering `run` both give `gpu__box__run`. MCP
   * fails the whole session on a duplicate registration, so one machine would
   * take an Agent's entire tool surface down. Deduplication therefore has to be
   * across every Satellite, not within one.
   */
  it("never registers one name twice, even across two satellites", () => {
    const names = registered([
      view("gpu", ["box__run"]),
      view("gpu--box", ["run"]),
    ]);
    expect(new Set(names).size, `duplicate in ${names.join(", ")}`).toBe(
      names.length,
    );
    expect(names).toContain("gpu__box__run");
  });

  /**
   * TEST_SCENARIO: The platform's own verbs collide the same way a tool does.
   * `gpu` offering `box__wait` registers `gpu__box__wait`, which is exactly what
   * `gpu--box`'s own wait verb renders. Guarding only the tools left the verbs
   * throwing out of the route handler, so every registered name goes through one
   * claim.
   */
  it("never registers a verb that a tool on another satellite already took", () => {
    const names = registered([
      view("gpu", ["box__wait"]),
      view("gpu--box", ["run"]),
    ]);
    expect(new Set(names).size, `duplicate in ${names.join(", ")}`).toBe(
      names.length,
    );
  });

  /**
   * TEST_SCENARIO: The job verbs are what an Agent uses to reach any job at all,
   * so a tool on one machine must not be able to take another machine's verb.
   * `gpu` offering `box__wait` renders exactly what `gpu--box`'s own wait verb
   * renders; claiming every machine's verbs before any machine's tools is what
   * decides that contest in the verb's favour. Both sides render the one name,
   * so the spec counts it rather than naming a winner.
   */
  it("gives a job verb to its own satellite, not to another's tool", () => {
    const names = registered([
      view("gpu", ["box__wait"]),
      view("gpu--box", ["run"]),
    ]);
    expect(names.filter((n) => n === "gpu__box__wait")).toHaveLength(1);
    expect(names, "gpu--box keeps every verb it needs").toEqual(
      expect.arrayContaining([
        "gpu__box__wait",
        "gpu__box__get",
        "gpu__box__cancel",
        "gpu__box__run",
      ]),
    );
    expect(names, "gpu's colliding tool is the one dropped").toHaveLength(7);
  });

  it("keeps its own verbs, and drops a satellite tool that would shadow one", () => {
    const names = registered([view("box", ["run"])]);
    expect(names).toEqual(["box__run", "box__wait", "box__get", "box__cancel"]);
  });

  /**
   * TEST_SCENARIO: A shell Satellite started without a name is called
   * user@hostname, and a hostname usually carries dots. Neither character is
   * one an MCP tool name may hold, so both fold into the separator's own
   * underscore rather than failing the Agent's session.
   */
  it("folds the @ and dots of a user@hostname satellite into a valid tool name", () => {
    const names = registered([view("jan@lab.local", ["run"])]);
    expect(names).toContain("jan_lab_local__run");
    expect(names.every((n) => /^[a-z0-9_]+$/.test(n))).toBe(true);
  });
});

describe("a claimed call", () => {
  const queued: JobRow = {
    owner: "alice",
    satellite: "gpu-box",
    sequence: 7,
    agentId: "agent-1",
    tool: "run",
    args: { cmd: ["./process.sh"] },
    status: "running",
    isError: false,
    exitCode: null,
    output: null,
    images: [],
    truncated: false,
    reason: null,
    cancelRequested: false,
    cancelSentAt: null,
    deliveredAt: null,
    wokeAt: null,
    awaitedUntil: null,
    startedAt: NOW,
    endedAt: null,
    createdAt: NOW,
  };

  function claimWith(
    agentName: (id: string) => Promise<string | null>,
    job: JobRow = queued,
    tools = satellite().tools,
  ) {
    const repo = {
      get: async () => satellite({ tools }),
      touch: async () => {},
      setDraining: async () => {},
      takeCancellations: async () => [],
      claimQueued: async () => [job],
    };
    return createSatelliteWorkerOps({
      repo: repo as never,
      fileChannel: stubFileChannel(),
      maxConcurrentCeiling: 64,
      deliverOutcome: async () => {},
      agentName,
    }).claim("alice", {
      satellite: "gpu-box",
      capacity: 4,
      waitMs: 0,
      incarnation: satellite().incarnation,
    });
  }

  it("names the agent that sent it, for the machine's log", async () => {
    const [item] = await claimWith(async () => "Builder");
    expect(item).toMatchObject({
      kind: "call",
      agent: { id: "agent-1", name: "Builder" },
    });
  });

  it("still goes out when the name cannot be looked up", async () => {
    const [item] = await claimWith(async () => {
      throw new Error("db down");
    });
    expect(item).toMatchObject({ agent: { id: "agent-1", name: null } });
  });
});
