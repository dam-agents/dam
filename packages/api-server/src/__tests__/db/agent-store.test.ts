import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import type { CoordinationV1Api } from "@kubernetes/client-node";
import { createDb, sql } from "db";
import { createControlAgentsRepository } from "../../modules/agent-store/agents-repository.js";
import { createControlAgentStateCache } from "../../modules/agent-store/cache.js";
import {
  createAgentChangeFeed,
  postgresChangeSource,
} from "../../modules/agent-store/feed.js";
import {
  deleteUserBudget,
  listUserBudgets,
  readUserBudget,
  readUserBudgetSizes,
  writeUserBudget,
} from "../../modules/agent-store/user-budgets.js";
import {
  absorbAgentStore,
  type AbsorbDeps,
} from "../../modules/agent-store/absorb.js";
import { passCutoverBarrier } from "../../modules/agent-store/barrier.js";
import {
  contractVerdict,
  readContractFacts,
} from "../../modules/agent-store/contract.js";
import { buildAgentStoreSnapshot } from "../../modules/agent-store/snapshot.js";
import { createControlAgentL7HostsPort } from "../../modules/agent-store/l7-hosts-control.js";
import type { KubeObject } from "../../modules/agents/infrastructure/k8s.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: the Postgres Agent and budget adapters on a real database. The unit suite pins the mapping and the feed; what only a real server can show is that the lifecycle statements behave as the versioned transactions the design asks for — a definition write that names its generation, a disable a wake cannot slip past, a pin released only by the version that set it, an activity restore that applies to exactly the write it undid, and a delete that takes the children with it — and that the absorb of the custom resources, the cutover barrier and the contract gate hold on the real store.

const reasonOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const AGENT = "agent-store-check";
const INTERLEAVE = "agent-store-interleave";
const INTERLEAVE_DELETE = "agent-store-interleave-delete";
const OWNER = "sub-store-check";
const INSTALL = {
  releaseName: "platform",
  namespace: "platform-agents",
  apiServer: "https://api.test:6443",
};

let database: FreshDatabase;
let connections: ReturnType<typeof createDb>;
let other: ReturnType<typeof createDb>;
let db: ReturnType<typeof createDb>["db"];
let cache: ReturnType<typeof createControlAgentStateCache>;
let feed: ReturnType<typeof createAgentChangeFeed>;
let repo: ReturnType<typeof createControlAgentsRepository>;

beforeAll(async () => {
  database = await freshDatabase();
  connections = createDb(database.url, { poolMax: 4 });
  other = createDb(database.url, { poolMax: 1 });
  db = connections.db;
  feed = createAgentChangeFeed({
    source: postgresChangeSource(connections.sql),
    snapshot: () => cache.snapshot(),
    onChange: (id) => cache.invalidate(id),
    log: () => {},
    relistIntervalMs: 60_000,
  });
  cache = createControlAgentStateCache({ db, feed, log: () => {} });
  await feed.start();
  repo = createControlAgentsRepository(db, cache);
});

afterAll(async () => {
  await cache?.stop();
  await other?.sql.end({ timeout: 5 });
  await connections?.sql.end({ timeout: 5 });
  await database?.drop();
});

const countOf = (rows: unknown): string | undefined =>
  (rows as Array<{ count: string }>)[0]?.count;

describe("the lifecycle statements", () => {
  afterAll(async () => {
    await cache.stop();
  });

  // TEST_SCENARIO: A create writes the definition, its signals and its hosts in one go.
  describe("a create", () => {
    let created: Awaited<ReturnType<typeof repo.create>>;

    beforeAll(async () => {
      created = await repo.create(
        {
          image: "agent:1",
          backend: { type: "vm" },
          resources: { limits: { cpu: "2", memory: "4Gi" } },
          hibernationTimeout: "90m0s",
          l7Hosts: ["a.test", "b.test"],
        },
        OWNER,
        AGENT,
      );
    });

    it("a create returns the Agent it wrote", () => {
      expect(created.id).toBe(AGENT);
    });

    it("the created Agent reads back ready-shaped", () => {
      expect(created.spec.image).toBe("agent:1");
    });

    it("its idle timeout survives as the same duration", () => {
      expect(created.spec.hibernationTimeout).toBe("1h30m0s");
    });

    it("its hosts survive as a set", () => {
      expect(created.spec.l7Hosts).toStrictEqual(["a.test", "b.test"]);
    });
  });

  // TEST_SCENARIO: A definition write names the generation it decided from.
  describe("a definition write", () => {
    let generation = "";

    it("a spec write at the live generation lands", async () => {
      const live = await repo.getLive(AGENT, OWNER);
      generation = live?.resourceVersion ?? "";
      const written = await repo.writeAgentSpec(AGENT, OWNER, {
        spec: { image: "agent:2" },
        annotations: {},
        resourceVersion: generation,
      });
      expect(written.ok, JSON.stringify(written)).toBe(true);
    });

    it("the same generation cannot be written twice", async () => {
      const stale = await repo.writeAgentSpec(AGENT, OWNER, {
        spec: { image: "agent:3" },
        annotations: {},
        resourceVersion: generation,
      });
      expect(stale).toMatchObject({ ok: false, reason: "conflict" });
    });

    it("the second write did not land", async () => {
      expect((await repo.getLive(AGENT, OWNER))?.spec.image).toBe("agent:2");
    });
  });

  // TEST_SCENARIO: The image-update decisions depend on more than the rendered spec: a pin or an activity bump after the read must refuse the write, and so must a newer observation, because the decision was made on the idle, ready Agent it saw.
  describe("a write decided on an older read", () => {
    it("a write decided on an older signals version is refused", async () => {
      const idleRead = await repo.getLive(AGENT, OWNER);
      expect(idleRead).toBeDefined();
      await repo.wake(AGENT);
      const refusedOnSignal = await repo.writeAgentSpec(AGENT, OWNER, {
        spec: { image: "agent:4" },
        annotations: {},
        resourceVersion: idleRead?.resourceVersion ?? "",
        signalVersion: idleRead?.signalVersion,
        statusVersion: idleRead?.statusVersion,
      });
      expect(refusedOnSignal).toMatchObject({ ok: false, reason: "conflict" });
    });

    it("the refused write did not land", async () => {
      expect((await repo.getLive(AGENT, OWNER))?.spec.image).toBe("agent:2");
    });
  });

  // TEST_SCENARIO: A disabled Agent cannot be woken; enabling clears the mark without waking.
  describe("a disable", () => {
    it("a wake on a disabled Agent is refused", async () => {
      await repo.setDisabled(AGENT, true);
      const wokeDisabled = await repo.wake(AGENT);
      expect(wokeDisabled).toMatchObject({
        ok: false,
        error: { type: "AgentDisabled" },
      });
    });

    it("a wake after enabling lands", async () => {
      await repo.setDisabled(AGENT, false);
      const wokeEnabled = await repo.wake(AGENT);
      expect(wokeEnabled.ok, JSON.stringify(wokeEnabled)).toBe(true);
    });
  });

  // TEST_SCENARIO: An invocation pin is released only by the version that set it.
  describe("an invocation pin", () => {
    let version: string | null = null;

    it("a pin is set", async () => {
      expect(await repo.setInvocationPin(AGENT)).toBe(true);
    });

    it("the pin reports its version", async () => {
      version = await repo.readInvocationPin(AGENT);
      expect(version).not.toBeNull();
    });

    it("a release at the wrong version does nothing", async () => {
      await repo.releaseInvocationPin(AGENT, "999999");
      expect(await repo.readInvocationPin(AGENT)).toBe(version);
    });

    it("a release at its version clears it", async () => {
      await repo.releaseInvocationPin(AGENT, version ?? "");
      expect(await repo.readInvocationPin(AGENT)).toBeNull();
    });
  });

  // TEST_SCENARIO: An activity restore applies to exactly the write it undid.
  describe("an activity restore", () => {
    let stamp: Awaited<ReturnType<typeof repo.wakeIfHibernated>> = null;
    const previousTime = (previousAt: string | null | undefined): number =>
      new Date(previousAt ?? "1970-01-01T00:00:00Z").getTime();

    it("an activity write reports what it replaced", async () => {
      stamp = await repo.wakeIfHibernated(AGENT);
      expect(stamp).not.toBeNull();
    });

    it("a restore after another activity write is a no-op", async () => {
      expect(stamp).not.toBeNull();
      if (stamp === null) return;
      await repo.wakeUnlessStopped(AGENT);
      await repo.restoreActivityIfUnchanged(AGENT, stamp);
      const afterRacingWake = await repo.getLive(AGENT, OWNER);
      expect(afterRacingWake?.quietSince).toBeDefined();
      expect(afterRacingWake?.quietSince?.getTime()).not.toBe(
        previousTime(stamp.previousAt),
      );
    });

    it("a restore with nothing in between puts the previous time back", async () => {
      const second = await repo.wakeIfHibernated(AGENT);
      expect(second).not.toBeNull();
      if (second === null) return;
      await repo.restoreActivityIfUnchanged(AGENT, second);
      const restored = await repo.getLive(AGENT, OWNER);
      expect(
        restored?.quietSince?.getTime(),
        `${restored?.quietSince?.toISOString()} vs ${second.previousAt}`,
      ).toBe(previousTime(second.previousAt));
    });
  });

  // TEST_SCENARIO: A restart copies the revision verbatim.
  it("a restart writes a roll revision", async () => {
    await repo.restart(AGENT, OWNER);
    const rolled = await cache.get(AGENT);
    expect(
      rolled?.metadata?.annotations?.["agent-platform.ai/roll-rev"] ?? "",
      JSON.stringify(rolled?.metadata?.annotations ?? {}),
    ).not.toBe("");
  });

  // TEST_SCENARIO: The controller's reclaim column is not the api-server's to write.
  it("the api-server cannot write the reclaim mark", async () => {
    let refused = false;
    try {
      await repo.patchAnnotation(
        AGENT,
        "agent-platform.ai/reclaimed-at",
        new Date().toISOString(),
      );
    } catch {
      refused = true;
    }
    expect(refused).toBe(true);
  });

  // TEST_SCENARIO: Budgets: a value sets, null inherits, a field left out is kept.
  describe("a budget", () => {
    it("a budget write records its operator", async () => {
      const writtenBudget = await writeUserBudget(db, {
        ownerSub: OWNER,
        change: { memory: "16Gi" },
        setBySub: "operator-1",
      });
      expect(writtenBudget.row?.setBySub).toBe("operator-1");
    });

    it("a field left out stays unset", async () => {
      expect((await readUserBudgetSizes(db, OWNER)).cpu).toBeNull();
    });

    it("a later write keeps the earlier field", async () => {
      await writeUserBudget(db, {
        ownerSub: OWNER,
        change: { cpu: "4" },
        setBySub: "operator-1",
      });
      const kept = await readUserBudgetSizes(db, OWNER);
      expect(kept.memory).toBe("16Gi");
      expect(kept.cpu).toBe("4");
    });

    it("dropping the last field deletes the row", async () => {
      await writeUserBudget(db, {
        ownerSub: OWNER,
        change: { cpu: null, memory: null },
        setBySub: "operator-1",
      });
      expect(await readUserBudget(db, OWNER)).toBeNull();
    });

    it("the list agrees", async () => {
      expect(
        (await listUserBudgets(db)).map((row) => row.ownerSub),
      ).not.toContain(OWNER);
    });

    it("a delete reports what it removed", async () => {
      await writeUserBudget(db, {
        ownerSub: OWNER,
        change: { storage: "20Gi" },
        setBySub: "operator-1",
      });
      expect((await deleteUserBudget(db, OWNER))?.storage).toBe("20Gi");
    });
  });

  // TEST_SCENARIO: the change feed is the platform's, not a stub's: a kit write and a disable both arrive through the real listener, and the cache serves the row after them rather than the one before.
  describe("the change feed", () => {
    it("a kit write publishes on the change feed", async () => {
      const listened = new Promise<void>((resolve) => {
        const subscription = feed.whenChanged(AGENT);
        void subscription.changed.then(() => {
          subscription.cancel();
          resolve();
        });
      });
      await repo.patchAnnotation(
        AGENT,
        "agent-platform.ai/starter-kit-onboarded",
        "2026-10-24T00:00:00Z",
      );
      const heard = await Promise.race([
        listened.then(() => true),
        new Promise<boolean>((resolve) =>
          setTimeout(() => resolve(false), 5_000),
        ),
      ]);
      expect(heard).toBe(true);
    });

    it("the cache serves the kit write it was notified of", async () => {
      const kitSeen = await cache.get(AGENT);
      expect(
        kitSeen?.metadata?.annotations?.[
          "agent-platform.ai/starter-kit-onboarded"
        ],
        JSON.stringify(kitSeen?.metadata?.annotations ?? {}),
      ).toBeDefined();
    });

    it("the cache serves the disable it was notified of", async () => {
      await repo.setDisabled(AGENT, true);
      const hidden = await cache.get(AGENT);
      await repo.setDisabled(AGENT, false);
      expect(
        hidden?.metadata?.annotations?.["agent-platform.ai/disabled"],
        JSON.stringify(hidden?.metadata?.annotations ?? {}),
      ).toBeDefined();
    });
  });

  // TEST_SCENARIO: two writers interleaved, not sequential — the competing write holds its lock uncommitted while the repository call starts, then commits. PostgreSQL re-checks the predicate after the wait, so the loser must see the winner's row, which a read-then-write could not.
  it("a wake that raced a committed disable is refused", async () => {
    await db.execute(
      sql`UPDATE control.agent_signals SET stop_requested_at = NULL, disabled_at = NULL WHERE agent_id = ${AGENT}`,
    );
    await other.sql`BEGIN`;
    await other.sql`UPDATE control.agent_signals SET disabled_at = now() WHERE agent_id = ${AGENT}`;
    const racing = repo.wake(AGENT);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await other.sql`COMMIT`;
    const raced = await racing;
    await db.execute(
      sql`UPDATE control.agent_signals SET disabled_at = NULL, stop_requested_at = NULL WHERE agent_id = ${AGENT}`,
    );
    expect(raced).toMatchObject({
      ok: false,
      error: { type: "AgentDisabled" },
    });
  });

  // TEST_SCENARIO: a kit apply on an existing Agent claims its Kit Version as one compare-and-set: the first claim lands, a second while it holds is refused, a release by another kit leaves it, and its own release clears it.
  describe("a kit claim", () => {
    const claimKit = "platform/claim-check@1";

    it("a kit claim lands on an Agent with no kit", async () => {
      expect(await repo.swapStarterKit(AGENT, null, claimKit)).toBe(true);
    });

    it("a second kit claim is refused while the first holds", async () => {
      expect(await repo.swapStarterKit(AGENT, null, "platform/other@1")).toBe(
        false,
      );
    });

    it("a release by another kit leaves the claim", async () => {
      expect(await repo.swapStarterKit(AGENT, "platform/other@1", null)).toBe(
        false,
      );
      expect((await repo.get(AGENT))?.starterKit).toBe(claimKit);
    });

    it("its own release clears the claim", async () => {
      expect(await repo.swapStarterKit(AGENT, claimKit, null)).toBe(true);
      expect((await repo.get(AGENT))?.starterKit).toBeUndefined();
    });
  });

  // TEST_SCENARIO: an observation the controller writes advances the version a decision compares, so a rollback decided before a condition changed is refused instead of landing on state it never saw.
  it("a write decided before a condition changed is refused", async () => {
    await db.execute(sql`
      INSERT INTO control.agent_status (agent_id, observed_generation) VALUES (${AGENT}, 1)
      ON CONFLICT (agent_id) DO NOTHING
    `);
    const beforeCondition = await repo.getLive(AGENT, OWNER);
    expect(beforeCondition).toBeDefined();
    await db.execute(sql`
      INSERT INTO control.agent_conditions (agent_id, type, status, reason, observed_generation, last_transition_at)
      VALUES (${AGENT}, 'StartFailed', 'True', 'CrashLoop', 1, now())
      ON CONFLICT (agent_id, type) DO UPDATE SET status = 'True', last_transition_at = now()
    `);
    const conditioned = await repo.writeAgentSpec(AGENT, OWNER, {
      spec: { image: "agent:2" },
      annotations: {},
      resourceVersion: beforeCondition?.resourceVersion ?? "",
      signalVersion: beforeCondition?.signalVersion,
      statusVersion: beforeCondition?.statusVersion,
    });
    expect(conditioned).toMatchObject({ ok: false, reason: "conflict" });
  });

  // TEST_SCENARIO: the reclaim columns are the controller's alone, and no api-server writer is allowed to touch them however it is written. The check pre-sets a mark the way the controller would, runs every writer, and asserts the columns are byte-identical afterwards — independent of how the code spells it.
  it("no api-server writer touches the reclaim columns", async () => {
    await db.execute(sql`
      UPDATE control.agent_signals
         SET reclaimed_at = now(), reclaimed_activity_token = gen_random_uuid()
       WHERE agent_id = ${AGENT}
    `);
    const reclaimOf = async () => {
      const rows = await db.execute<{
        at: string | null;
        token: string | null;
      }>(
        sql`SELECT reclaimed_at::text AS at, reclaimed_activity_token::text AS token
              FROM control.agent_signals WHERE agent_id = ${AGENT}`,
      );
      const row = (
        rows as unknown as Array<{ at: string | null; token: string | null }>
      )[0];
      return `${row?.at ?? ""}|${row?.token ?? ""}`;
    };
    const reclaimBefore = await reclaimOf();
    const reclaimStamp = await repo.wakeIfHibernated(AGENT);
    await repo.wake(AGENT);
    await repo.wakeUnlessStopped(AGENT);
    await repo.requestStop(AGENT);
    await repo.setDisabled(AGENT, true);
    await repo.setDisabled(AGENT, false);
    await repo.setInvocationPin(AGENT);
    const pin = await repo.readInvocationPin(AGENT);
    await repo.releaseInvocationPin(AGENT, pin ?? "");
    await repo.restart(AGENT, OWNER);
    await repo.patchAnnotation(
      AGENT,
      "agent-platform.ai/kit-update-skipped",
      "0123456789abcdef0123456789abcdef01234567",
    );
    await repo.patchSpec(AGENT, { name: "renamed" });
    if (reclaimStamp !== null)
      await repo.restoreActivityIfUnchanged(AGENT, reclaimStamp);
    const reclaimAfter = await reclaimOf();
    await db.execute(
      sql`UPDATE control.agent_signals SET reclaimed_at = NULL, reclaimed_activity_token = NULL WHERE agent_id = ${AGENT}`,
    );
    expect(reclaimAfter, `${reclaimBefore} -> ${reclaimAfter}`).toBe(
      reclaimBefore,
    );
  });

  const withDeadline = async <T>(
    name: string,
    work: Promise<T>,
  ): Promise<T> => {
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`${name} did not finish in 15 s`)),
        15_000,
      ),
    );
    return Promise.race([work, timeout]);
  };

  // TEST_SCENARIO: the controller's status transaction and a definition write interleaved. The controller holds the signals row shared and is about to insert an observation whose foreign key needs a key-share lock on the definition. A definition row taken FOR UPDATE blocks that lock while the api-server waits for the signals row — a deadlock the api-server side loses. FOR NO KEY UPDATE is compatible with the key-share lock, so both transactions commit.
  it("a status transaction and a definition write do not deadlock", async () => {
    await repo.create(
      {
        image: "agent:1",
        backend: { type: "vm" },
        resources: { limits: { cpu: "1", memory: "2Gi" } },
      },
      OWNER,
      INTERLEAVE,
    );
    const interleaveLive = await repo.getLive(INTERLEAVE, OWNER);
    expect(interleaveLive).toBeDefined();
    let interleaveWrite: Promise<unknown> = Promise.resolve();
    const controllerStatus = other.sql.begin(async (tx) => {
      await tx`SELECT version FROM control.agent_signals WHERE agent_id = ${INTERLEAVE} FOR SHARE`;
      interleaveWrite = repo.writeAgentSpec(INTERLEAVE, OWNER, {
        spec: { name: "interleaved" },
        annotations: {},
        resourceVersion: interleaveLive?.resourceVersion ?? "",
      });
      await new Promise((resolve) => setTimeout(resolve, 250));
      await tx`INSERT INTO control.agent_conditions
                 (agent_id, type, status, reason, observed_generation, last_transition_at)
               VALUES (${INTERLEAVE}, 'Interleave', 'False', 'Held', 1, now())`;
    });
    await withDeadline("the status transaction", controllerStatus);
    await withDeadline("the definition write", interleaveWrite);
  });

  // TEST_SCENARIO: the same interleaving with a delete. The controller holds the status row and is about to change a condition the cascade would remove; a delete that starts cascading before taking the signals lock waits on the condition while the trigger waits on the status row. Taking the signals lock first makes the delete wait for the whole status transaction instead.
  it("a delete and a status transaction do not deadlock", async () => {
    await repo.create(
      {
        image: "agent:1",
        backend: { type: "vm" },
        resources: { limits: { cpu: "1", memory: "2Gi" } },
      },
      OWNER,
      INTERLEAVE_DELETE,
    );
    await db.execute(sql`
      INSERT INTO control.agent_status (agent_id, observed_generation)
      VALUES (${INTERLEAVE_DELETE}, 1) ON CONFLICT (agent_id) DO NOTHING
    `);
    await db.execute(sql`
      INSERT INTO control.agent_conditions
        (agent_id, type, status, reason, observed_generation, last_transition_at)
      VALUES (${INTERLEAVE_DELETE}, 'Ready', 'True', 'AllPodsReady', 1, now())
      ON CONFLICT (agent_id, type) DO NOTHING
    `);
    let deleteWrite: Promise<boolean> = Promise.resolve(false);
    const controllerDelete = other.sql.begin(async (tx) => {
      await tx`SELECT version FROM control.agent_signals WHERE agent_id = ${INTERLEAVE_DELETE} FOR SHARE`;
      await tx`SELECT 1 FROM control.agent_status WHERE agent_id = ${INTERLEAVE_DELETE} FOR UPDATE`;
      deleteWrite = repo.delete(INTERLEAVE_DELETE, OWNER);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await tx`UPDATE control.agent_conditions SET message = 'held'
                 WHERE agent_id = ${INTERLEAVE_DELETE} AND type = 'Ready'`;
    });
    await withDeadline("the delete", controllerDelete);
    expect(await withDeadline("the delete", deleteWrite)).toBe(true);
  });

  // TEST_SCENARIO: the cache lists what the store holds, and a delete takes the children with it.
  describe("a delete", () => {
    it("the cache lists the Agent by owner", async () => {
      const listed = await cache.list(OWNER);
      expect(listed.map((obj) => obj.metadata?.name)).toContain(AGENT);
    });

    it("a delete reports success", async () => {
      expect(await repo.delete(AGENT, OWNER)).toBe(true);
    });

    it("a delete takes the signals row with it", async () => {
      const gone = await db.execute<{ count: string }>(
        sql`SELECT count(*)::text AS count FROM control.agent_signals WHERE agent_id = ${AGENT}`,
      );
      expect(countOf(gone)).toBe("0");
    });

    it("the definition is gone", async () => {
      const remaining = await db.execute<{ count: string }>(
        sql`SELECT count(*)::text AS count FROM control.agents WHERE id = ${AGENT}`,
      );
      expect(countOf(remaining)).toBe("0");
    });
  });

  // TEST_SCENARIO: the L7 host projection over the rows writes the sets an agent has now and advances the definition's generation, which is what reached the machine as a spec change before the switch.
  describe("the L7 host projection", () => {
    let l7: ReturnType<typeof createControlAgentL7HostsPort>;
    let l7Agent: Awaited<ReturnType<typeof repo.create>>;
    let generationBefore = 0;
    const hostsOf = async (): Promise<string> => {
      const rows = (await db.execute(
        sql`SELECT host FROM control.agent_l7_hosts WHERE agent_id = ${l7Agent.id} ORDER BY host`,
      )) as unknown as Array<{ host: string }>;
      return rows.map((row) => row.host).join(",");
    };
    const generationOf = async (): Promise<number> => {
      const rows = (await db.execute(
        sql`SELECT generation FROM control.agents WHERE id = ${l7Agent.id}`,
      )) as unknown as Array<{ generation: string }>;
      return Number(rows[0]?.generation ?? "0");
    };

    beforeAll(async () => {
      l7 = createControlAgentL7HostsPort(db);
      l7Agent = await repo.create(
        { image: "agent:1", backend: { type: "vm" } },
        OWNER,
        "l7-check",
      );
      generationBefore = await generationOf();
    });

    it("the L7 port writes the rows", async () => {
      await l7.set(l7Agent.id, ["a.example.test", "b.example.test"]);
      expect(await hostsOf()).toBe("a.example.test,b.example.test");
    });

    it("the L7 port removes a host", async () => {
      await l7.set(l7Agent.id, ["b.example.test"]);
      expect(await hostsOf()).toBe("b.example.test");
    });

    it("an L7 change advances the generation", async () => {
      expect(await generationOf()).toBeGreaterThan(generationBefore);
    });

    it("an empty set removes the rows", async () => {
      await l7.set(l7Agent.id, []);
      const hosts = await hostsOf();
      await repo.delete(l7Agent.id);
      expect(hosts).toBe("");
    });
  });
});

const ABSORB_AGENT = "agent-store-absorb";
const ABSORB_BUDGET = "budget-sub-absorb";

const kubeAgent = (granted: string[]): KubeObject => ({
  apiVersion: "agent-platform.ai/v1",
  kind: "Agent",
  metadata: {
    name: ABSORB_AGENT,
    uid: "123e4567-e89b-42d3-a456-426614174000",
    generation: 9,
    creationTimestamp: "2026-10-01T08:00:00Z",
    labels: { "agent-platform.ai/owner": OWNER },
    annotations: { "agent-platform.ai/roll-rev": "rev-absorb" },
  } as KubeObject["metadata"],
  spec: {
    image: "agent:absorb",
    backend: { type: "vm" },
    resources: { limits: { cpu: "2", memory: "4Gi" } },
    hibernationTimeout: "30m0s",
    l7Hosts: ["absorb.example.test"],
    grantedConnectionIds: granted,
  },
  status: { conditions: [] },
});

const kubeBudget = (): KubeObject => ({
  apiVersion: "agent-platform.ai/v1",
  kind: "UserBudget",
  metadata: {
    name: ABSORB_BUDGET,
    uid: null,
  } as unknown as KubeObject["metadata"],
  spec: { owner: "sub-absorb", cpu: "2" },
});

describe("the absorb of the custom resources", () => {
  const markerData: Array<Record<string, string>> = [];
  const stored = new Map<string, Buffer>();
  const backupStore = {
    put: async (key: string, body: Buffer) => void stored.set(key, body),
    get: async (key: string) => stored.get(key) ?? null,
  };
  let granted = false;

  const absorb = (
    deps: Pick<AbsorbDeps, "listCustomObjects"> & Partial<AbsorbDeps>,
  ) =>
    absorbAgentStore({
      db,
      logger: { info: () => {}, warn: () => {}, error: () => {} } as never,
      writeMarker: async (data) => void markerData.push(data),
      readMarker: async () => markerData.at(-1) ?? null,
      install: INSTALL,
      store: null,
      backupKeyPrefix: "crd-snapshots/test",
      backupRefPrefix: "s3://bucket",
      defaults: { cpuLimit: "1", memoryLimit: "2Gi" },
      absorbedByVersion: "test",
      now: new Date(),
      ...deps,
    });
  const failureOf = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
      return "";
    } catch (cause) {
      return reasonOf(cause);
    }
  };
  const emptyStore = async (): Promise<void> => {
    await db.execute(sql`DELETE FROM control.agents`);
    await db.execute(sql`DELETE FROM control.user_budgets`);
    await db.execute(sql`DELETE FROM control.crd_snapshots`);
    await db.execute(sql`DELETE FROM control.agent_store`);
  };
  const snapshotCount = async (): Promise<number> => {
    const rows = await db.execute(
      sql`SELECT count(*)::int AS n FROM control.crd_snapshots`,
    );
    return Number((rows as unknown as Array<{ n: number }>)[0]?.n ?? 0);
  };
  const stamp = async (): Promise<Date | null> => {
    const rows = await db.execute(
      sql`SELECT absorbed_at FROM control.agent_store WHERE id = 1`,
    );
    const value = (rows as unknown as Array<{ absorbed_at: Date | null }>)[0];
    return value?.absorbed_at ?? null;
  };
  const agentCount = async (): Promise<number> => {
    const rows = await db.execute(
      sql`SELECT count(*)::int AS n FROM control.agents WHERE id = ${ABSORB_AGENT}`,
    );
    return Number((rows as unknown as Array<{ n: number }>)[0]?.n ?? 0);
  };

  beforeAll(async () => {
    await emptyStore();
    const grantRows = await db.execute(
      sql`SELECT count(*)::int AS n FROM public.connection_grants WHERE agent_id = ${ABSORB_AGENT}`,
    );
    granted =
      Number((grantRows as unknown as Array<{ n: number }>)[0]?.n ?? 0) === 0;
  });

  // TEST_SCENARIO: a grant the database does not hold stops the absorb before anything is written, and names the Agent.
  describe("a connection-grant mismatch", () => {
    it("the absorb refuses a connection-grant mismatch", async () => {
      const refusedAgent = kubeAgent(granted ? ["only-on-resource"] : []);
      const refused = await failureOf(
        absorb({
          listCustomObjects: async (plural) =>
            plural === "agents" ? [refusedAgent] : [kubeBudget()],
        }),
      );
      expect(refused).toContain("connection grants");
    });

    it("a refused absorb wrote no stamp", async () => {
      expect(await stamp()).toBeNull();
    });

    it("a refused absorb imported no row", async () => {
      expect(await agentCount()).toBe(0);
    });
  });

  // TEST_SCENARIO: an object store that cannot read the copy back is no backup, so the absorb aborts before a row exists.
  describe("an unverifiable backup", () => {
    it("an unverifiable backup fails the absorb closed", async () => {
      const backupRefusal = await failureOf(
        absorb({
          listCustomObjects: async (plural) =>
            plural === "agents" ? [kubeAgent([])] : [kubeBudget()],
          store: { put: async () => {}, get: async () => null },
        }),
      );
      expect(backupRefusal).toContain("cannot be read back");
    });

    it("a failed backup wrote no stamp", async () => {
      expect(await stamp()).toBeNull();
    });
  });

  // TEST_SCENARIO: the absorb commits the rows, the archive and the stamp together; a rerun finds the stamp and writes nothing twice.
  describe("an absorb", () => {
    let first: Awaited<ReturnType<typeof absorbAgentStore>>;

    beforeAll(async () => {
      first = await absorb({
        listCustomObjects: async (plural) =>
          plural === "agents" ? [kubeAgent([])] : [kubeBudget()],
        store: backupStore,
        now: new Date("2026-10-24T12:00:00.000Z"),
      });
    });

    it("the absorb committed", () => {
      expect(first.status).toBe("absorbed");
    });

    it("the Agent became a row", async () => {
      expect(await agentCount()).toBe(1);
    });

    it("the archive became snapshot rows", async () => {
      expect(await snapshotCount()).toBe(2);
    });

    it("the store carries the stamp", async () => {
      expect(await stamp()).not.toBeNull();
    });

    it("the marker names the store and the stamp", () => {
      expect(markerData.at(-1)?.store).toBe("postgres");
      expect(markerData.at(-1)?.["absorbed-at"]).toBe(
        "2026-10-24T12:00:00.000Z",
      );
    });

    it("the verified copy is in the object store", () => {
      const digest = createHash("sha256")
        .update(
          buildAgentStoreSnapshot({
            agents: [kubeAgent([])],
            budgets: [kubeBudget()],
          }).yaml,
        )
        .digest("hex");
      expect(stored.get(`crd-snapshots/test/${digest}.yaml`)).toBeDefined();
    });

    it("a rerun skips the import and rewrites the marker", async () => {
      const second = await absorb({
        listCustomObjects: async () => {
          throw new Error("a rerun must not read the custom resources again");
        },
        store: backupStore,
      });
      expect(second.status).toBe("skipped");
      expect(await snapshotCount()).toBe(2);
    });
  });

  // TEST_SCENARIO: a kill after the commit but before the marker write leaves the stamp; the next start skips the import and writes the marker, so neither state is lost nor written twice.
  describe("a kill after the commit", () => {
    it("a kill after the commit leaves the stamp and no marker", async () => {
      await emptyStore();
      markerData.length = 0;
      let markerAttempts = 0;
      const killed = await failureOf(
        absorb({
          listCustomObjects: async (plural) =>
            plural === "agents" ? [kubeAgent([])] : [kubeBudget()],
          writeMarker: async () => {
            markerAttempts += 1;
            throw new Error("killed writing the marker");
          },
          readMarker: async () => null,
          store: backupStore,
        }),
      );
      expect(killed).toContain("killed writing the marker");
      expect(await stamp()).not.toBeNull();
      expect(markerAttempts).toBe(1);
    });

    it("the next start recovers from the commit", async () => {
      const recovered = await absorb({
        listCustomObjects: async () => {
          throw new Error("a recovery must not import again");
        },
        store: backupStore,
      });
      expect(recovered.status).toBe("skipped");
      expect(await agentCount()).toBe(1);
      expect(markerData.at(-1)?.store).toBe("postgres");
    });
  });

  // TEST_SCENARIO: a database another install absorbed is refused even though its stamp and rows are complete: the report names the install, and a mismatch is a refusal before any write.
  it("the absorb refuses a database another install absorbed", async () => {
    await db.execute(
      sql`UPDATE control.agent_store SET absorb_report = jsonb_set(absorb_report, '{install,releaseName}', '"other-install"') WHERE id = 1`,
    );
    const foreignAbsorb = await failureOf(
      absorb({
        listCustomObjects: async () => {
          throw new Error(
            "a foreign database must not list the custom resources",
          );
        },
        writeMarker: async () => {
          throw new Error("a foreign database must not write the marker");
        },
        readMarker: async () => null,
      }),
    );
    await db.execute(
      sql`UPDATE control.agent_store SET absorb_report = jsonb_set(absorb_report, '{install,releaseName}', '"platform"') WHERE id = 1`,
    );
    expect(foreignAbsorb).toContain("another install");
  });

  // TEST_SCENARIO: a cluster marker that names an absorbed store over a database with no stamp is refused: the rows it would import belong to another store.
  it("the absorb refuses an absorbed marker over a database with no stamp", async () => {
    const stampBefore = await stamp();
    await db.execute(
      sql`UPDATE control.agent_store SET absorbed_at = NULL WHERE id = 1`,
    );
    const markerOverEmpty = await failureOf(
      absorb({
        listCustomObjects: async () => [kubeAgent([])],
        writeMarker: async () => {},
        readMarker: async () => ({
          store: "postgres",
          "absorbed-at": "2026-01-01T00:00:00.000Z",
        }),
      }),
    );
    await db.execute(
      sql`UPDATE control.agent_store SET absorbed_at = ${stampBefore} WHERE id = 1`,
    );
    expect(markerOverEmpty).toContain("holds no absorb stamp");
  });

  // TEST_SCENARIO: the barrier opens only when the Lease's holder is the controller that recorded its anchor pass, and it never waits again once it has recorded the switch.
  describe("the cutover barrier", () => {
    const holder = "controller-pod-1";
    const leases = {
      readNamespacedLease: async () => ({ spec: { holderIdentity: holder } }),
    } as unknown as CoordinationV1Api;
    let storeStamp = "";

    beforeAll(async () => {
      await db.execute(
        sql`UPDATE control.agent_store SET controller_holder = ${holder}, anchors_ensured_at = now() WHERE id = 1`,
      );
      await db.execute(
        sql`UPDATE control.agent_store SET switch_completed_at = NULL WHERE id = 1`,
      );
      const rawStamp = await stamp();
      storeStamp =
        rawStamp === null
          ? ""
          : typeof rawStamp === "string"
            ? new Date(rawStamp).toISOString()
            : rawStamp.toISOString();
    });

    it("the barrier refuses a database the marker does not name", async () => {
      let foreignRefused = false;
      try {
        await passCutoverBarrier({
          db,
          leases,
          namespace: "test",
          leaseName: "platform-controller",
          markerAbsorbedAt: "2026-01-01T00:00:00.000Z",
          log: () => {},
          pollMs: 1,
          deadlineMs: 100,
        });
      } catch {
        foreignRefused = true;
      }
      expect(foreignRefused).toBe(true);
    });

    it("the barrier passes for the recorded holder and records the switch", async () => {
      const passed = await passCutoverBarrier({
        db,
        leases,
        namespace: "test",
        leaseName: "platform-controller",
        markerAbsorbedAt: storeStamp,
        log: () => {},
        pollMs: 1,
        deadlineMs: 1_000,
      });
      const switchedRows = await db.execute(
        sql`SELECT switch_completed_at FROM control.agent_store WHERE id = 1`,
      );
      const switchedAt = (
        switchedRows as unknown as Array<{ switch_completed_at: Date | null }>
      )[0]?.switch_completed_at;
      expect(passed).toBe("passed");
      expect(switchedAt ?? null).not.toBeNull();
    });

    it("a completed switch never waits again", async () => {
      const again = await passCutoverBarrier({
        db,
        leases: {
          readNamespacedLease: async () => {
            throw new Error("a completed switch must not read the Lease again");
          },
        } as unknown as CoordinationV1Api,
        namespace: "test",
        leaseName: "platform-controller",
        markerAbsorbedAt: storeStamp,
        log: () => {},
        pollMs: 1,
        deadlineMs: 100,
      });
      expect(again).toBe("already");
    });
  });

  // TEST_SCENARIO: an install whose cluster does not serve the kinds lists nothing at all (the client answers 404 with nothing), absorbs zero documents, and its contract gate accepts the empty archive it declares. The same store can never pass that claim once it has absorbed something.
  describe("an install with no custom resources", () => {
    const factsAt = (emptyArchive: boolean) =>
      readContractFacts(db, {
        now: new Date("2026-10-24T14:00:00.000Z"),
        attestedSha256: null,
        emptyArchive,
        expectedRecipient: null,
        readObject: null,
      });

    it("a fresh install with no custom resources absorbs nothing", async () => {
      await emptyStore();
      markerData.length = 0;
      const fresh = await absorb({
        listCustomObjects: async () => [],
        now: new Date("2026-10-24T13:00:00.000Z"),
      });
      expect(fresh.status).toBe("absorbed");
      expect(await snapshotCount()).toBe(0);
    });

    it("the contract gate accepts an install that never absorbed a resource", async () => {
      await db.execute(
        sql`UPDATE control.agent_store SET switch_completed_at = now() WHERE id = 1`,
      );
      const freshVerdict = contractVerdict(await factsAt(true));
      expect(
        freshVerdict,
        freshVerdict.ok ? "" : freshVerdict.reason,
      ).toMatchObject({ ok: true, archived: false });
    });

    it("the gate refuses an unclaimed empty archive", async () => {
      expect(contractVerdict(await factsAt(false)).ok).toBe(false);
    });
  });
});
