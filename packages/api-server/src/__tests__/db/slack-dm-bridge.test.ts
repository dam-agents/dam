import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import {
  deleteEmailIdentityLink,
  findExternalLinksByIdentity,
  findIdentityByExternalUser,
  insertEmailIdentityLinkIfAbsent,
  upsertIdentityLink,
} from "../../modules/channels/infrastructure/identity-links-repository.js";
import { createSlackDmBridgesRepository } from "../../modules/channels/infrastructure/slack-dm-bridges-repository.js";
import {
  claimSlackDefaultIfVacantTx,
  findSlackBindingsByChannelId,
  handSlackDefaultToFirstReachableTx,
  listChannelsByAgentTx,
  upsertChannelTx,
} from "../../modules/agents/infrastructure/channel-bindings-repository.js";
import { createOwnerRequestCardsRepository } from "../../modules/channels/infrastructure/owner-request-cards-repository.js";
import {
  createAgentsService,
  type SlackBindingPort,
} from "../../modules/agents/services/agents-service.js";
import type { InfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: the DM Bridge's Postgres record on a real database. The unit suite models the store and the service; what only a real server can show is that the statements settle what they promise — a pairing inserts an identity link once and never moves it, a Keycloak sign-in promotes that row, a conversation's default is claimed only while it is vacant, two workspaces that share a conversation id keep separate bindings, and the record answers whether this call created it, blocks turns once revoked and offers the greeting to exactly one caller.

const OWNER = "sub-bridge-check";
const OTHER_OWNER = "sub-bridge-check-other";
const AGENT = "agent-bridge-check";
const OTHER_AGENT = "agent-bridge-check-other";
const TEAM = "T0BRIDGECHECK";
const OTHER_TEAM = "T0BRIDGECHECK2";
const USER = "U0BRIDGECHECK";
const OTHER_USER = "U0BRIDGECHECK2";
const PROBE_USER = "U0BRIDGECHECK3";
const RACE_USER = "U0BRIDGECHECK5";
const RACE_AGENT = "agent-bridge-check-race";
const DM = "D0BRIDGECHECK";
const OPT_OUT_USER = "U0BRIDGECHECK6";
const LEGACY_USER = "U0BRIDGECHECK7";
const COLLEAGUE_USER = "U0BRIDGECHECK8";
const RELEASED_USER = "U0BRIDGECHECK9";
const COLLEAGUE_OWNER = "sub-bridge-check-colleague";
const COLLEAGUE_AGENT = "agent-bridge-check-colleague";
const OPT_OUT_DM = "D0BRIDGECHECKOPTOUT";
const OPT_OUT_CHANNEL = "C0BRIDGECHECKOPTOUT";

let database: FreshDatabase;
let connections: ReturnType<typeof createDb>;
let reassign: ReturnType<typeof createDb>;
let db: ReturnType<typeof createDb>["db"];
let bridges: ReturnType<typeof createSlackDmBridgesRepository>;
let identity: {
  insert: ReturnType<typeof insertEmailIdentityLinkIfAbsent>;
  upsert: ReturnType<typeof upsertIdentityLink>;
  find: ReturnType<typeof findIdentityByExternalUser>;
  deleteEmail: ReturnType<typeof deleteEmailIdentityLink>;
};
let reassignLinks: ReturnType<typeof upsertIdentityLink>;

beforeAll(async () => {
  database = await freshDatabase();
  connections = createDb(database.url, { poolMax: 4 });
  db = connections.db;
  bridges = createSlackDmBridgesRepository(db);
  identity = {
    insert: insertEmailIdentityLinkIfAbsent(db),
    upsert: upsertIdentityLink(db),
    find: findIdentityByExternalUser(db),
    deleteEmail: deleteEmailIdentityLink(db),
  };
  reassign = createDb(database.url, { poolMax: 1 });
  reassignLinks = upsertIdentityLink(reassign.db);
});

afterAll(async () => {
  await reassign?.sql.end({ timeout: 5 });
  await connections?.sql.end({ timeout: 5 });
  await database?.drop();
});

const connectArgs = (
  ownerSub: string,
  agentId: string,
  teamId: string,
  dmChannelId: string,
  slackUserId: string,
) => ({
  ownerSub,
  agentId,
  teamId,
  dmChannelId,
  slackUserId,
  insertEmailLink: false,
});

const bindingsIn = async (channelId: string, teamId: string) =>
  (await findSlackBindingsByChannelId(db)(channelId)).filter(
    (binding) => binding.teamId === teamId,
  );

const bindSlack = (
  agentId: string,
  owner: string,
  teamId: string,
  channelId: string,
) =>
  db.execute(
    sql`insert into channels (agent_id, owner, type, config) values (${agentId}, ${owner}, 'slack', ${sql`jsonb_build_object('teamId', cast(${teamId} as text), 'slackChannelId', cast(${channelId} as text))`})`,
  );

describe("a pairing", () => {
  it("a pairing inserts the link", async () => {
    expect(await identity.insert("slack", USER, OWNER, TEAM)).toBe(true);
  });

  it("a second pairing inserts nothing", async () => {
    expect(await identity.insert("slack", USER, OWNER, TEAM)).toBe(false);
  });

  it("and the row is the pairing's", async () => {
    expect((await identity.find("slack", USER))?.keycloakSub).toBe(OWNER);
  });

  it("a pairing of the same account by another person inserts nothing", async () => {
    expect(await identity.insert("slack", USER, OTHER_OWNER, TEAM)).toBe(false);
  });

  it("so the link still belongs to the first owner", async () => {
    expect((await identity.find("slack", USER))?.keycloakSub).toBe(OWNER);
  });

  it("a sign-in promotes the pairing to a proven link", async () => {
    await identity.upsert("slack", USER, OWNER, TEAM);
    expect((await identity.find("slack", USER))?.source).toBe("oauth");
  });

  it("an owner's links come back workspace first, so a destination does not move between reads", async () => {
    await identity.insert("slack", PROBE_USER, OWNER, undefined);
    expect(
      (await findExternalLinksByIdentity(db)("slack", OWNER))[0]?.teamId,
    ).toBe(TEAM);
  });
});

describe("a connect", () => {
  let first: Awaited<ReturnType<typeof bridges.settleConnect>>;
  let second: Awaited<ReturnType<typeof bridges.settleConnect>>;

  it("a connect settles a binding and a record", async () => {
    first = await bridges.settleConnect(
      connectArgs(OWNER, AGENT, TEAM, DM, USER),
    );
    expect(first.ok, JSON.stringify(first)).toBe(true);
  });

  it("and this call created both", () => {
    expect(first).toMatchObject({
      binding: { created: true },
      bridge: { created: true },
    });
  });

  it("and the DM's default is its own", () => {
    expect(first).toMatchObject({ ok: true, binding: { isDefault: true } });
  });

  it("the binding carries the workspace it was proven in", async () => {
    const bindings = await findSlackBindingsByChannelId(db)(DM);
    expect(bindings, JSON.stringify(bindings)).toHaveLength(1);
    expect(bindings[0]?.teamId).toBe(TEAM);
  });

  it("a second connect creates nothing and says so", async () => {
    second = await bridges.settleConnect(
      connectArgs(OWNER, AGENT, TEAM, DM, USER),
    );
    expect(second).toMatchObject({
      ok: true,
      binding: { created: false },
      bridge: { created: false },
    });
  });

  it("and keeps the default where it is", () => {
    expect(second).toMatchObject({ ok: true, binding: { isDefault: true } });
  });

  it("the same conversation id in another workspace is its own binding", async () => {
    await identity.insert("slack", OTHER_USER, OTHER_OWNER, OTHER_TEAM);
    const otherTeam = await bridges.settleConnect(
      connectArgs(OTHER_OWNER, OTHER_AGENT, OTHER_TEAM, DM, OTHER_USER),
    );
    expect(otherTeam).toMatchObject({
      ok: true,
      binding: { created: true, isDefault: true },
    });
  });

  it("and the first workspace's binding is untouched", async () => {
    expect(await bindingsIn(DM, TEAM)).toHaveLength(1);
  });

  it("a second agent joins beside the default without taking it", async () => {
    const vacant = await bridges.settleConnect(
      connectArgs(OWNER, OTHER_AGENT, TEAM, DM, USER),
    );
    expect(vacant).toMatchObject({
      ok: true,
      binding: { created: true, isDefault: false },
    });
  });
});

/* UNIT_BOUNDARY_DESCRIPTION: two connects can claim at the same moment, and
 * exactly one of them may post; the greeting columns and the claim token are
 * what make that true under real SQL rather than in one process's memory. */
describe("the greeting", () => {
  let winner: string;

  it("concurrent connects win the greeting exactly once", async () => {
    const claims = await Promise.all([
      bridges.claimHello(AGENT, TEAM, DM, USER),
      bridges.claimHello(AGENT, TEAM, DM, USER),
      bridges.claimHello(AGENT, TEAM, DM, USER),
    ]);
    const winners = claims.filter((token) => token !== null);
    expect(winners, JSON.stringify(claims)).toHaveLength(1);
    winner = winners[0]!;
  });

  it("a claim that lost cannot record the greeting", async () => {
    expect(
      await Promise.all([
        bridges.recordHello(AGENT, TEAM, DM, USER, "not-the-token"),
        bridges.releaseHello(AGENT, TEAM, DM, USER, "not-the-token"),
      ]),
    ).toEqual([false, false]);
  });

  it("the winning claim records it", async () => {
    expect(await bridges.recordHello(AGENT, TEAM, DM, USER, winner)).toBe(true);
  });

  it("a recorded greeting is never repeated", async () => {
    expect(await bridges.claimHello(AGENT, TEAM, DM, USER)).toBeNull();
  });

  /* UNIT_BOUNDARY_DESCRIPTION: a claim nobody finished goes stale, and the
   * attempt that takes it over owns the bookkeeping — the earlier sender can
   * neither record nor release the greeting any more. */
  describe("a stale claim", () => {
    let takenOver: string | null;

    it("a stale claim is taken over", async () => {
      await db.execute(
        sql`update slack_dm_bridges set hello_posted_at = null, hello_claim_token = 'stale-token',
            hello_claimed_at = now() - interval '10 minutes'
          where agent_id = ${AGENT} and team_id = ${TEAM} and dm_channel_id = ${DM}`,
      );
      takenOver = await bridges.claimHello(AGENT, TEAM, DM, USER);
      expect(takenOver).not.toBeNull();
      expect(takenOver).not.toBe("stale-token");
    });

    it("the superseded sender cannot record its late success", async () => {
      expect(
        await bridges.recordHello(AGENT, TEAM, DM, USER, "stale-token"),
      ).toBe(false);
    });

    it("nor release the new claim", async () => {
      expect(
        await bridges.releaseHello(AGENT, TEAM, DM, USER, "stale-token"),
      ).toBe(false);
    });

    it("and the new claim still owns the greeting", async () => {
      expect(await bridges.recordHello(AGENT, TEAM, DM, USER, takenOver!)).toBe(
        true,
      );
    });
  });
});

describe("a revoke", () => {
  let revokeGeneration: number;
  const revokeAt = (generation: number) =>
    bridges.revokeBridge({
      agentId: AGENT,
      teamId: TEAM,
      dmChannelId: DM,
      slackUserId: USER,
      ownerSub: OWNER,
      generation,
    });

  it("a revoke releases the binding, its threads and the email link", async () => {
    revokeGeneration = (await bridges.find(AGENT, TEAM, DM))!.generation;
    const revoked = await revokeAt(revokeGeneration);
    expect(revoked).toMatchObject({ outcome: "revoked", linksRemoved: 0 });
  });

  it("and the record says so", async () => {
    expect((await bridges.find(AGENT, TEAM, DM))?.state).toBe("revoked");
  });

  it("a revoked record keeps blocking", async () => {
    expect(await bridges.blocked(AGENT, TEAM, DM)).toBe(true);
  });

  it("a stale revoke deletes nothing", async () => {
    expect((await revokeAt(revokeGeneration)).outcome).toBe("superseded");
  });

  /* TEST_SCENARIO: a revoke read at one generation, a connect that opens the
   * next, and the revoke then running. This is sequential on purpose: the
   * transaction under the lock is what closes the window, so what is asserted
   * here is that a revoke carrying a stale generation deletes nothing. */
  it("a new connect reopens the same record at a new generation", async () => {
    const reconnect = await bridges.settleConnect(
      connectArgs(OWNER, AGENT, TEAM, DM, USER),
    );
    expect(reconnect).toMatchObject({ ok: true, bridge: { created: false } });
    expect(reconnect.ok ? reconnect.bridge.generation : 0).toBeGreaterThan(
      revokeGeneration,
    );
    expect(await bridges.blocked(AGENT, TEAM, DM)).toBe(false);
  });

  it("a revoke read before a reconnect deletes nothing of it", async () => {
    const staleRevoke = await revokeAt(revokeGeneration);
    expect(staleRevoke.outcome).toBe("superseded");
    expect(
      (await bridges.bindingsInConversation(TEAM, DM)).map(
        (binding) => binding.agentId,
      ),
    ).toContain(AGENT);
    expect((await bridges.find(AGENT, TEAM, DM))?.state).toBe("active");
  });
});

/* UNIT_BOUNDARY_DESCRIPTION: a sign-in that proves a different owner retires
 * the previous owner's Bridge in the same transaction, so the DM can no
 * longer reach their Agent even if the sign-in waited for a connect to
 * commit; the same owner signing in again leaves it working. */
describe("a sign-in for another owner", () => {
  it("a sign-in for another owner closes the previous owner's Bridge", async () => {
    await reassignLinks("slack", USER, OTHER_OWNER, TEAM);
    expect((await bridges.find(AGENT, TEAM, DM))?.state).toBe("revoking");
  });

  it("and the DM stops admitting turns", async () => {
    expect(await bridges.blocked(AGENT, TEAM, DM)).toBe(true);
  });

  it("a sign-in by the same owner leaves the Bridge working", async () => {
    await bridges.settleConnect(
      connectArgs(OTHER_OWNER, AGENT, TEAM, DM, USER),
    );
    await reassignLinks("slack", USER, OTHER_OWNER, TEAM);
    expect((await bridges.find(AGENT, TEAM, DM))?.state).toBe("active");
  });

  /* UNIT_BOUNDARY_DESCRIPTION: a greeting claimed before a revoke must not be
   * able to finish against the generation a later connect opened. The reopen
   * clears the claim token, so a completion carrying the old one is refused
   * even in the window before the new generation claims its own greeting. */
  describe("a greeting claimed before a revoke", () => {
    let pending: string | null;

    it("a reopen clears the claim a revoke interrupted", async () => {
      pending = await bridges.claimHello(AGENT, TEAM, DM, USER);
      await bridges.revokeBridge({
        agentId: AGENT,
        teamId: TEAM,
        dmChannelId: DM,
        slackUserId: USER,
        ownerSub: OTHER_OWNER,
        generation: (await bridges.find(AGENT, TEAM, DM))!.generation,
      });
      const reopened = await bridges.settleConnect(
        connectArgs(OTHER_OWNER, AGENT, TEAM, DM, USER),
      );
      expect(pending).not.toBeNull();
      expect(reopened.ok).toBe(true);
      expect((await bridges.find(AGENT, TEAM, DM))?.helloClaimToken).toBeNull();
    });

    it("and the late completion of that claim is refused", async () => {
      expect(pending).not.toBeNull();
      expect(await bridges.recordHello(AGENT, TEAM, DM, USER, pending!)).toBe(
        false,
      );
    });

    it("while the reopened generation can greet", async () => {
      expect(await bridges.claimHello(AGENT, TEAM, DM, USER)).not.toBeNull();
    });
  });

  /* TEST_SCENARIO: a concurrency smoke check rather than a forced barrier —
   * five rounds start each of the two in turn, which raises the chance of the
   * interleaving without pinning it. Whichever commits first, a record must
   * never be `active` for an owner the link no longer names. */
  it("a sign-in racing a connect never leaves another owner's Bridge open", async () => {
    let unsafe = 0;
    for (let round = 0; round < 5; round += 1) {
      await reassignLinks("slack", USER, OWNER, TEAM);
      const connect = () =>
        bridges.settleConnect(connectArgs(OWNER, AGENT, TEAM, DM, USER));
      const signIn = () => reassignLinks("slack", USER, OTHER_OWNER, TEAM);
      if (round % 2 === 0) await Promise.all([connect(), signIn()]);
      else await Promise.all([signIn(), connect()]);
      const link = await identity.find("slack", USER);
      const record = await bridges.find(AGENT, TEAM, DM);
      if (record?.state === "active" && record.ownerSub !== link?.keycloakSub)
        unsafe += 1;
    }
    expect(unsafe).toBe(0);
  });

  /* TEST_SCENARIO: another smoke check, for the race that has no row to lock —
   * a connect inserting the first link while a sign-in proves who the person
   * is. Rounds alternate which one starts; after both, an active record must
   * belong to the owner the link actually names. */
  it("a sign-in racing the first link never leaves another owner's Bridge open", async () => {
    let wrongOwner = 0;
    for (let round = 0; round < 6; round += 1) {
      await db.execute(
        sql`delete from slack_dm_bridges where agent_id = ${RACE_AGENT}`,
      );
      await db.execute(
        sql`delete from channels where agent_id = ${RACE_AGENT}`,
      );
      await db.execute(
        sql`delete from identity_links where external_user_id = ${RACE_USER}`,
      );
      const connect = () =>
        bridges.settleConnect({
          ...connectArgs(OWNER, RACE_AGENT, TEAM, DM, RACE_USER),
          insertEmailLink: true,
        });
      const prove = () => reassignLinks("slack", RACE_USER, OTHER_OWNER, TEAM);
      if (round % 2 === 0) await Promise.all([connect(), prove()]);
      else await Promise.all([prove(), connect()]);
      const link = await identity.find("slack", RACE_USER);
      const record = await bridges.find(RACE_AGENT, TEAM, DM);
      if (record?.state === "active" && record.ownerSub !== link?.keycloakSub)
        wrongOwner += 1;
    }
    expect(wrongOwner).toBe(0);
  });
});

/* TEST_SCENARIO: AC-47/AC-48/whispers — Disconnect on the Home tab, as one
 * transaction at its own edge: this workspace's bindings of that DM go, whatever
 * owner's Agent made them, with the threads they opened there and this
 * workspace's *active* Bridge records for it — a record another command
 * released is that Agent's own veto and stays. Only the clicker's link in the
 * clicked workspace goes; a colleague's link there, a legacy link and every
 * channel binding stay. */
describe("Disconnect on the Home tab", () => {
  beforeAll(async () => {
    await identity.insert("slack", OPT_OUT_USER, OWNER, TEAM);
    await identity.insert("slack", COLLEAGUE_USER, COLLEAGUE_OWNER, TEAM);
    await identity.insert("slack", LEGACY_USER, OTHER_OWNER, undefined);
    await bridges.settleConnect(
      connectArgs(OWNER, AGENT, TEAM, OPT_OUT_DM, OPT_OUT_USER),
    );
    await bindSlack(COLLEAGUE_AGENT, COLLEAGUE_OWNER, TEAM, OPT_OUT_DM);
    await bindSlack(AGENT, OWNER, TEAM, OPT_OUT_CHANNEL);
    /* UNIT_BOUNDARY_DESCRIPTION: the same IM id bound in another workspace, with a
     * record another command released: the press is made in one workspace, so that
     * workspace's rows go and this one keeps its binding, its record and its veto. */
    await identity.insert("slack", OTHER_USER, OTHER_OWNER, OTHER_TEAM);
    await identity.insert("slack", RELEASED_USER, COLLEAGUE_OWNER, TEAM);
    await bindSlack(OTHER_AGENT, OTHER_OWNER, OTHER_TEAM, OPT_OUT_DM);
    await bridges.settleConnect(
      connectArgs(OTHER_OWNER, OTHER_AGENT, OTHER_TEAM, OPT_OUT_DM, OTHER_USER),
    );
    /* UNIT_BOUNDARY_DESCRIPTION: an independent release of the very DM the press is
     * made on, so the assertion below can only hold while the press deletes active
     * records alone. */
    await bridges.settleConnect(
      connectArgs(
        COLLEAGUE_OWNER,
        COLLEAGUE_AGENT,
        TEAM,
        OPT_OUT_DM,
        RELEASED_USER,
      ),
    );
    await bridges.revokeBridge({
      agentId: COLLEAGUE_AGENT,
      teamId: TEAM,
      dmChannelId: OPT_OUT_DM,
      slackUserId: RELEASED_USER,
      ownerSub: COLLEAGUE_OWNER,
      generation: (await bridges.find(COLLEAGUE_AGENT, TEAM, OPT_OUT_DM))!
        .generation,
    });
    await db.execute(
      sql`insert into slack_owned_threads (channel_id, thread_ts, team_id, agent_id, session_id, first_line, delivered_up_to) values (${OPT_OUT_DM}, '1.1', ${TEAM}, ${AGENT}, 's-1', 'hi', '1.1')`,
    );

    await db.transaction((tx) =>
      bridges.disconnectDm(tx, {
        teamId: TEAM,
        dmChannelId: OPT_OUT_DM,
        slackUserId: OPT_OUT_USER,
        ownerSub: OWNER,
      }),
    );
  });

  it("a press releases this workspace's Agents from the DM", async () => {
    expect(await bindingsIn(OPT_OUT_DM, TEAM)).toEqual([]);
  });

  it("and the clicker's link in this workspace is gone", async () => {
    expect(await identity.find("slack", OPT_OUT_USER)).toBeNull();
  });

  it("while a colleague's link in the same workspace survives", async () => {
    expect((await identity.find("slack", COLLEAGUE_USER))?.keycloakSub).toBe(
      COLLEAGUE_OWNER,
    );
  });

  it("and a legacy link that recorded no workspace survives too", async () => {
    expect((await identity.find("slack", LEGACY_USER))?.keycloakSub).toBe(
      OTHER_OWNER,
    );
  });

  it("the mark is written", async () => {
    expect(await bridges.optOut(TEAM, OPT_OUT_USER)).toBe(true);
  });

  it("the DM's active record here is gone, so nothing vetoes that Agent elsewhere", async () => {
    expect(await bridges.find(AGENT, TEAM, OPT_OUT_DM)).toBeNull();
    expect(await bridges.blocked(AGENT, TEAM, OPT_OUT_DM)).toBe(false);
  });

  it("a released record of this very DM keeps its veto", async () => {
    expect((await bridges.find(COLLEAGUE_AGENT, TEAM, OPT_OUT_DM))?.state).toBe(
      "revoked",
    );
    expect(await bridges.blocked(COLLEAGUE_AGENT, TEAM, OPT_OUT_DM)).toBe(true);
  });

  it("the threads those Agents owned there are gone", async () => {
    const threadsLeft = await db.execute(
      sql`select 1 from slack_owned_threads where channel_id = ${OPT_OUT_DM} and team_id = ${TEAM}`,
    );
    expect(threadsLeft).toHaveLength(0);
  });

  it("a channel binding of the same workspace is untouched", async () => {
    expect(await bindingsIn(OPT_OUT_CHANNEL, TEAM)).toHaveLength(1);
  });

  it("the same DM bound in another workspace keeps that binding and its record", async () => {
    expect(await bindingsIn(OPT_OUT_DM, OTHER_TEAM)).toHaveLength(1);
    expect(
      (await bridges.find(OTHER_AGENT, OTHER_TEAM, OPT_OUT_DM))?.state,
    ).toBe("active");
  });

  /* TEST_SCENARIO: D435 — a connect that was already running may still write its
   * binding, and the person fixes it by pressing again without their link: their
   * own mark authorizes the repeat, which deletes no link. */
  it("a repeat with no link closes a racing bind and deletes no other link", async () => {
    await bindSlack(AGENT, OWNER, TEAM, OPT_OUT_DM);
    await db.transaction((tx) =>
      bridges.disconnectDm(tx, {
        teamId: TEAM,
        dmChannelId: OPT_OUT_DM,
        slackUserId: OPT_OUT_USER,
        ownerSub: null,
      }),
    );
    expect(await bindingsIn(OPT_OUT_DM, TEAM)).toHaveLength(0);
    expect(await bridges.optOut(TEAM, OPT_OUT_USER)).toBe(true);
    expect((await identity.find("slack", RELEASED_USER))?.keycloakSub).toBe(
      COLLEAGUE_OWNER,
    );
  });

  /* TEST_SCENARIO: and a repeat is only the person's own: with no mark, a press
   * that names no link changes nothing. */
  it("a repeat nobody pressed is refused", async () => {
    const noPress = await db
      .transaction((tx) =>
        bridges.disconnectDm(tx, {
          teamId: TEAM,
          dmChannelId: OPT_OUT_DM,
          slackUserId: RELEASED_USER,
          ownerSub: null,
        }),
      )
      .then(() => "ran")
      .catch(() => "refused");
    expect(noPress).toBe("refused");
  });

  /* TEST_SCENARIO: the write proves the workspace inside its own transaction —
   * a link that names another workspace closes nothing here. */
  it("a link that names another workspace closes nothing", async () => {
    await identity.upsert("slack", LEGACY_USER, OTHER_OWNER, OTHER_TEAM);
    const movedAway = await db
      .transaction((tx) =>
        bridges.disconnectDm(tx, {
          teamId: TEAM,
          dmChannelId: OPT_OUT_CHANNEL,
          slackUserId: LEGACY_USER,
          ownerSub: OTHER_OWNER,
        }),
      )
      .then(() => "ran")
      .catch(() => "refused");
    expect(movedAway).toBe("refused");
    expect((await identity.find("slack", LEGACY_USER))?.teamId).toBe(
      OTHER_TEAM,
    );
    expect(
      (await findSlackBindingsByChannelId(db)(OPT_OUT_CHANNEL)).length,
    ).toBeGreaterThan(0);
  });
});

/* TEST_SCENARIO: AC-49 — the mark refuses a pairing while it stands, and the
 * Get started sign-in writes the link and nothing else: the mark is cleared by
 * the completed bind, and the next pairing settles as it did before. */
describe("the mark", () => {
  it("a pairing is refused while the mark stands and writes nothing", async () => {
    const refusedSettle = await bridges.settleConnect(
      connectArgs(OWNER, AGENT, TEAM, OPT_OUT_DM, OPT_OUT_USER),
    );
    expect(refusedSettle).toEqual({ ok: false, code: "opted-out" });
    expect(await bridges.bindingsInConversation(TEAM, OPT_OUT_DM)).toHaveLength(
      0,
    );
  });

  it("a Get started sign-in alone clears no mark", async () => {
    await identity.upsert("slack", OPT_OUT_USER, OWNER, TEAM);
    expect(await bridges.optOut(TEAM, OPT_OUT_USER)).toBe(true);
  });

  it("a completed Get started bind clears the mark", async () => {
    await db.transaction((tx) =>
      bridges.clearOptOut(tx, {
        teamId: TEAM,
        slackUserId: OPT_OUT_USER,
        mintedAt: Date.now(),
      }),
    );
    expect(await bridges.optOut(TEAM, OPT_OUT_USER)).toBe(false);
  });

  it("and the next connect settles as it did before the mark", async () => {
    const afterReconnect = await bridges.settleConnect(
      connectArgs(OWNER, AGENT, TEAM, OPT_OUT_DM, OPT_OUT_USER),
    );
    expect(afterReconnect).toMatchObject({
      ok: true,
      bridge: { created: true },
    });
  });
});

/* TEST_SCENARIO: AC-49 through the production bind — the real Agents service
 * with the real channel write: a completed Get started of the assistant clears
 * the mark, a picker choice of another Agent does not, and an ordinary channel
 * bind leaves it alone. */
/* UNIT_BOUNDARY_DESCRIPTION: the bind as production runs it — the real Agents
 * service, the real channel write, the real DM records — so the order "judge the
 * press, write the binding, then consume it" is checked end to end and not in the
 * repository alone. The deps outside that path are stubs that throw when touched,
 * so a check that quietly took another road fails loudly. */
describe("the bind through production", () => {
  const owner = "sub-bind-check";
  const agent = "agent-bind-check";
  const team = "T0BINDCHECK";
  const user = "U0BINDCHECK";
  const dm = "D0BINDCHECK";
  const infra: InfraAgent = {
    id: agent,
    name: "Bind check",
    owner,
    spec: { name: "Bind check", image: "example.com/agent:latest" },
    sweepable: false,
    restricted: false,
    lifetimeMs: 0,
    ready: false,
    hibernated: false,
    stopRequested: false,
    pinned: false,
    disabled: false,
    overBudget: false,
    podRestarts: 0,
  };
  const unused = <T extends object>(fields: Partial<T> = {}): T =>
    new Proxy(fields, {
      get(target, key) {
        if (key in target) return Reflect.get(target, key);
        throw new Error(`unexpected dependency: ${String(key)}`);
      },
    }) as T;
  let bindDb: ReturnType<typeof createDb>;
  type AgentsServiceDeps = Parameters<typeof createAgentsService>[0];

  beforeAll(() => {
    bindDb = createDb(database.url, { poolMax: 1 });
  });

  afterAll(async () => {
    await bindDb?.sql.end({ timeout: 5 });
  });

  const bindService = (
    flow: {
      slackChannelId: string;
      teamId: string;
      slackUserId: string;
      keycloakSub: string;
      onboard: boolean;
      createdAt: number;
    },
    opts: { assistant?: boolean } = {},
  ) => {
    let alive = true;
    const greeted: string[] = [];
    const binding: SlackBindingPort = {
      peekFlow: async () => (alive ? flow : null),
      consumeFlow: async () => {
        alive = false;
      },
      isAssistant: async (id) => opts.assistant !== false && id === agent,
      ownsSlackAccount: async () => true,
      welcome: async (_agentId, _teamId, dmChannelId) => {
        greeted.push(dmChannelId);
      },
      postMessage: async () => ({ ok: true as const }),
      brand: { name: "DAM", short: "dam" },
    };
    const agents = createAgentsService(
      unused<AgentsServiceDeps>({
        owner,
        actor: owner,
        viewer: null,
        repo: unused<AgentsServiceDeps["repo"]>({
          get: async () => infra,
          isOwnedBy: async () => true,
        }),
        unitOfWork: bindDb.db.transaction.bind(bindDb.db),
        channelsTxRepo: {
          upsertChannel: (tx, agentId, channel) =>
            upsertChannelTx(tx, owner, agentId, channel),
          listByAgent: (tx, agentId) =>
            listChannelsByAgentTx(tx, owner, agentId),
          claimDefaultIfVacant: (tx, agentId, slackChannelId) =>
            claimSlackDefaultIfVacantTx(tx, owner, agentId, slackChannelId),
          handDefaultToFirstReachable: handSlackDefaultToFirstReachableTx,
        },
        findSlackBindings: findSlackBindingsByChannelId(db),
        resolveSlackWorkspace: async () => ({ kind: "unknown" }),
        clearDmOptOut: bridges.clearOptOut,
        slackBinding: binding,
        agentEnvRepo: unused(),
        registrySecretPort: unused(),
        secretRefs: unused(),
        agentDefaultLimits: { cpu: "1", memory: "1Gi" },
        agentIdleTimeoutMinutes: 5,
        cleanupHooks: [],
        readTemplateSpec: async () => null,
        runtimeMutator: unused(),
        contributionsProgress: unused(),
        agentServiceStatus: unused(),
        listChannelsByOwner: async () => new Map(),
        listChannelsByAgent: async () => [],
        deleteChannelByType: async () => {},
        deleteSlackChannelByAgent: async () => false,
        forgetSlackThreads: async () => 0,
        forgetAllSlackThreads: async () => {},
        onboardingChecklists: { readMany: async () => new Map() },
        editors: unused(),
        resolveUserEmail: async () => null,
        resolveSlackConversationLabels: async () => [],
        readSlackLoopGuardDrops: async () => new Map(),
      }),
    );
    return { agents, greeted, binding };
  };

  /* UNIT_BOUNDARY_DESCRIPTION: the real bind of the assistant into a person's DM
   * clears the mark a press left, in the transaction that writes the binding — a
   * press older than the flow, which is the only one such a flow undoes. */
  it("a Get started bind through production clears the mark and greets", async () => {
    await identity.insert("slack", user, owner, team);
    await db.execute(
      sql`insert into slack_dm_opt_outs (team_id, slack_user_id, created_at) values (${team}, ${user}, now() - interval '60 seconds')`,
    );
    const fresh = bindService({
      slackChannelId: dm,
      teamId: team,
      slackUserId: user,
      keycloakSub: owner,
      onboard: true,
      createdAt: Date.now(),
    });
    const bound = await fresh.agents.bindSlackChannel(agent, "flow-fresh");
    expect(bound, JSON.stringify(bound)).toMatchObject({ ok: true });
    expect(
      (await findSlackBindingsByChannelId(db)(dm)).filter(
        (row) => row.agentId === agent,
      ),
    ).toHaveLength(1);
    expect(await bridges.optOut(team, user)).toBe(false);
    expect(fresh.greeted).toContain(dm);
  });

  /* UNIT_BOUNDARY_DESCRIPTION: a "Get started" that binds another Agent the person
   * picked is an allowed choice, and it clears no mailbox suppression: only the
   * assistant answers the DM the press closed. */
  it("a picker choice of another Agent binds and leaves the mark alone", async () => {
    await db.execute(sql`delete from channels where agent_id = ${agent}`);
    await db.execute(
      sql`delete from slack_dm_bridges where agent_id = ${agent}`,
    );
    await db.execute(
      sql`insert into slack_dm_opt_outs (team_id, slack_user_id) values (${team}, ${user}) on conflict do nothing`,
    );
    const picked = bindService(
      {
        slackChannelId: dm,
        teamId: team,
        slackUserId: user,
        keycloakSub: owner,
        onboard: true,
        createdAt: Date.now(),
      },
      { assistant: false },
    );
    const pickedBound = await picked.agents.bindSlackChannel(
      agent,
      "flow-pick",
    );
    expect(pickedBound, JSON.stringify(pickedBound)).toMatchObject({
      ok: true,
    });
    expect(await bridges.optOut(team, user)).toBe(true);
  });

  /* UNIT_BOUNDARY_DESCRIPTION: and a bind that is not that one leaves the mark
   * alone, exactly as main's channel binds do. */
  it("an ordinary bind leaves the mark alone", async () => {
    await db.execute(
      sql`insert into slack_dm_opt_outs (team_id, slack_user_id) values (${team}, ${user}) on conflict do nothing`,
    );
    await db.execute(sql`delete from channels where agent_id = ${agent}`);
    const channel = bindService({
      slackChannelId: "C0BINDCHECK",
      teamId: team,
      slackUserId: user,
      keycloakSub: owner,
      onboard: false,
      createdAt: Date.now(),
    });
    const channelBound = await channel.agents.bindSlackChannel(
      agent,
      "flow-channel",
    );
    expect(channelBound, JSON.stringify(channelBound)).toMatchObject({
      ok: true,
    });
    expect(await bridges.optOut(team, user)).toBe(true);
  });
});

/* TEST_SCENARIO: red 1/2 — the drawing detach answers the coordinates the row
 * had, and every press renews the mark so a flow minted between two presses
 * undoes neither of them. */
describe("the drawings and the mark's order", () => {
  let cards: ReturnType<typeof createOwnerRequestCardsRepository>;
  let cardId: string;
  let flowMinted: Date;

  beforeAll(() => {
    cards = createOwnerRequestCardsRepository(db, "everyone");
  });

  it("a detach answers the coordinates the drawing had and forgets them", async () => {
    const card = await cards.openCard({
      ownerSub: OWNER,
      agentId: AGENT,
      teamId: TEAM,
      kind: "turn",
    });
    cardId = card.id;
    await cards.setPosted(
      card.id,
      { dmChannel: OPT_OUT_CHANNEL, messageTs: "77.1", postedAt: new Date() },
      { dmChannel: null, messageTs: null },
    );
    const detached = await db.transaction((tx) =>
      cards.detachDrawingsInDm(tx, {
        teamId: TEAM,
        dmChannelId: OPT_OUT_CHANNEL,
      }),
    );
    const stored = await cards.openCardsInTeam(OWNER, TEAM);
    const detail = JSON.stringify({ detached, stored });
    expect(detached, detail).toHaveLength(1);
    expect(detached[0], detail).toMatchObject({
      dmChannel: OPT_OUT_CHANNEL,
      messageTs: "77.1",
    });
    const row = stored.find((candidate) => candidate.id === card.id);
    expect(row?.dmChannel ?? null, detail).toBeNull();
    expect(row?.sealedAt, detail).not.toBeNull();
  });

  it("and the drawing it could not be told about is not written back", async () => {
    expect(
      await cards.setPosted(
        cardId,
        { dmChannel: OPT_OUT_CHANNEL, messageTs: "77.2", postedAt: new Date() },
        { dmChannel: OPT_OUT_CHANNEL, messageTs: "77.1" },
      ),
    ).toBe(false);
  });

  it("a repeat press renews the mark's order", async () => {
    /* UNIT_BOUNDARY_DESCRIPTION: the mark is backdated to the first press and the
     * flow is minted between the two, so only a renewal at the repeat can put the
     * mark after it. */
    const firstPress = new Date(Date.now() - 5000);
    flowMinted = new Date(Date.now() - 1000);
    await db.execute(
      sql`insert into slack_dm_opt_outs (team_id, slack_user_id, created_at) values (${TEAM}, ${OPT_OUT_USER}, to_timestamp(${firstPress.getTime() / 1000})) on conflict (team_id, slack_user_id) do update set created_at = excluded.created_at`,
    );
    await identity.upsert("slack", OPT_OUT_USER, OWNER, TEAM);
    await db.transaction((tx) =>
      bridges.disconnectDm(tx, {
        teamId: TEAM,
        dmChannelId: OPT_OUT_DM,
        slackUserId: OPT_OUT_USER,
        ownerSub: null,
      }),
    );
    const afterRepeat = await db.execute(
      sql`select created_at from slack_dm_opt_outs where team_id = ${TEAM} and slack_user_id = ${OPT_OUT_USER}`,
    );
    expect(afterRepeat, JSON.stringify(afterRepeat)).toHaveLength(1);
    expect(
      new Date(String(afterRepeat[0]!.created_at)).getTime(),
      JSON.stringify(afterRepeat),
    ).toBeGreaterThan(flowMinted.getTime());
  });

  it("and a flow minted between the two presses clears nothing", async () => {
    await db.transaction((tx) =>
      bridges.clearOptOut(tx, {
        teamId: TEAM,
        slackUserId: OPT_OUT_USER,
        mintedAt: flowMinted.getTime(),
      }),
    );
    expect(await bridges.optOut(TEAM, OPT_OUT_USER)).toBe(true);
  });

  /* TEST_SCENARIO: and a press whose transaction fails leaves the mark as it
   * was, because the mark and the deletions are one transaction. */
  it("a press that fails rolls its deletions and its mark back together", async () => {
    await bindSlack(AGENT, OWNER, TEAM, OPT_OUT_DM);
    await db
      .transaction(async (tx) => {
        await bridges.disconnectDm(tx, {
          teamId: TEAM,
          dmChannelId: OPT_OUT_DM,
          slackUserId: OPT_OUT_USER,
          ownerSub: null,
        });
        throw new Error("a failure after the writes");
      })
      .catch(() => undefined);
    expect(await bindingsIn(OPT_OUT_DM, TEAM)).toHaveLength(1);
    expect(await bridges.optOut(TEAM, OPT_OUT_USER)).toBe(true);
  });
});
