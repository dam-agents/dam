/**
 * TEST_OVERVIEW: the DM Bridge's Postgres record on a real database. The unit
 * suite models the store and the service; what only a real server can show is
 * that the statements settle what they promise — a pairing inserts an identity
 * link once and never moves it, a Keycloak sign-in promotes that row, a
 * conversation's default is claimed only while it is vacant, two workspaces
 * that share a conversation id keep separate bindings, and the record answers
 * whether this call created it, blocks turns once revoked and offers the
 * greeting to exactly one caller.
 *
 * Run by `mise run //packages/api-server:test:slack-dm-bridge` against a
 * disposable database with this branch's migrations applied.
 */
import { createDb, sql } from "db";
import {
  deleteEmailIdentityLink,
  findExternalLinksByIdentity,
  findIdentityByExternalUser,
  insertEmailIdentityLinkIfAbsent,
  upsertIdentityLink,
} from "../src/modules/channels/infrastructure/identity-links-repository.js";
import { createSlackDmBridgesRepository } from "../src/modules/channels/infrastructure/slack-dm-bridges-repository.js";
import { findSlackBindingsByChannelId } from "../src/modules/agents/infrastructure/channel-bindings-repository.js";

const url = process.env.SLACK_DM_BRIDGE_DATABASE_URL;
if (!url) {
  process.stderr.write(
    "SLACK_DM_BRIDGE_DATABASE_URL must point at a disposable database with the migrations applied\n",
  );
  process.exit(2);
}

const { db, sql: client } = createDb(url, { poolMax: 4 });
const failures: string[] = [];
let checked = 0;

function check(name: string, ok: boolean, detail = ""): void {
  checked += 1;
  if (ok) process.stdout.write(`  ok   ${name}\n`);
  else {
    failures.push(`${name}${detail ? `: ${detail}` : ""}`);
    process.stdout.write(`  FAIL ${name}${detail ? `: ${detail}` : ""}\n`);
  }
}

const OWNER = "sub-bridge-check";
const OTHER_OWNER = "sub-bridge-check-other";
const AGENT = "agent-bridge-check";
const OTHER_AGENT = "agent-bridge-check-other";
const TEAM = "T0BRIDGECHECK";
const OTHER_TEAM = "T0BRIDGECHECK2";
const USER = "U0BRIDGECHECK";
const OTHER_USER = "U0BRIDGECHECK2";
const PROBE_USER = "U0BRIDGECHECK3";
const DELETE_USER = "U0BRIDGECHECK4";
const RACE_USER = "U0BRIDGECHECK5";
const RACE_AGENT = "agent-bridge-check-race";
const DM = "D0BRIDGECHECK";
const OPT_OUT_USER = "U0BRIDGECHECK6";
const LEGACY_USER = "U0BRIDGECHECK7";
const COLLEAGUE_USER = "U0BRIDGECHECK8";
const COLLEAGUE_OWNER = "sub-bridge-check-colleague";
const COLLEAGUE_AGENT = "agent-bridge-check-colleague";
const OPT_OUT_DM = "D0BRIDGECHECKOPTOUT";
const OPT_OUT_CHANNEL = "C0BRIDGECHECKOPTOUT";

const bridges = createSlackDmBridgesRepository(db);
const identity = {
  insert: insertEmailIdentityLinkIfAbsent(db),
  upsert: upsertIdentityLink(db),
  find: findIdentityByExternalUser(db),
  deleteEmail: deleteEmailIdentityLink(db),
};

async function cleanup(): Promise<void> {
  await db.execute(
    sql`delete from slack_dm_bridges where agent_id in (${AGENT}, ${OTHER_AGENT}, ${RACE_AGENT}, ${COLLEAGUE_AGENT})`,
  );
  await db.execute(
    sql`delete from channels where agent_id in (${AGENT}, ${OTHER_AGENT}, ${RACE_AGENT}, ${COLLEAGUE_AGENT})`,
  );
  await db.execute(
    sql`delete from identity_links where external_user_id in (${USER}, ${OTHER_USER}, ${PROBE_USER}, ${DELETE_USER}, ${RACE_USER}, ${OPT_OUT_USER}, ${LEGACY_USER}, ${COLLEAGUE_USER})`,
  );
  await db.execute(
    sql`delete from slack_dm_opt_outs where slack_user_id in (${OPT_OUT_USER}, ${LEGACY_USER}, ${COLLEAGUE_USER})`,
  );
  await db.execute(
    sql`delete from slack_owned_threads where agent_id in (${AGENT}, ${COLLEAGUE_AGENT})`,
  );
}

async function main(): Promise<void> {
  await cleanup();

  check(
    "a pairing inserts the link",
    (await identity.insert("slack", USER, OWNER, TEAM)) === true,
  );
  check(
    "a second pairing inserts nothing",
    (await identity.insert("slack", USER, OWNER, TEAM)) === false,
  );
  check(
    "and the row is the pairing's",
    (await identity.find("slack", USER))?.keycloakSub === OWNER,
  );
  check(
    "a pairing of the same account by another person inserts nothing",
    (await identity.insert("slack", USER, OTHER_OWNER, TEAM)) === false,
  );
  check(
    "so the link still belongs to the first owner",
    (await identity.find("slack", USER))?.keycloakSub === OWNER,
  );

  await identity.upsert("slack", USER, OWNER, TEAM);
  check(
    "a sign-in promotes the pairing to a proven link",
    (await identity.find("slack", USER))?.source === "oauth",
  );

  await identity.insert("slack", PROBE_USER, OWNER, null);
  check(
    "an owner's links come back workspace first, so a destination does not move between reads",
    (await findExternalLinksByIdentity(db)("slack", OWNER))[0]?.teamId === TEAM,
  );

  const first = await bridges.settleConnect({
    ownerSub: OWNER,
    agentId: AGENT,
    teamId: TEAM,
    dmChannelId: DM,
    slackUserId: USER,
    insertEmailLink: false,
  });
  check("a connect settles a binding and a record", first.ok === true);
  check(
    "and this call created both",
    first.ok && first.binding.created && first.bridge.created,
  );
  check("and the DM's default is its own", first.ok && first.binding.isDefault);

  const bindings = await findSlackBindingsByChannelId(db)(DM);
  check(
    "the binding carries the workspace it was proven in",
    bindings.length === 1 && bindings[0]?.teamId === TEAM,
    JSON.stringify(bindings),
  );

  const second = await bridges.settleConnect({
    ownerSub: OWNER,
    agentId: AGENT,
    teamId: TEAM,
    dmChannelId: DM,
    slackUserId: USER,
    insertEmailLink: false,
  });
  check(
    "a second connect creates nothing and says so",
    second.ok && !second.binding.created && !second.bridge.created,
  );
  check(
    "and keeps the default where it is",
    second.ok && second.binding.isDefault,
  );

  await identity.insert("slack", OTHER_USER, OTHER_OWNER, OTHER_TEAM);
  const otherTeam = await bridges.settleConnect({
    ownerSub: OTHER_OWNER,
    agentId: OTHER_AGENT,
    teamId: OTHER_TEAM,
    dmChannelId: DM,
    slackUserId: OTHER_USER,
    insertEmailLink: false,
  });
  check(
    "the same conversation id in another workspace is its own binding",
    otherTeam.ok && otherTeam.binding.created && otherTeam.binding.isDefault,
  );
  check(
    "and the first workspace's binding is untouched",
    (await findSlackBindingsByChannelId(db)(DM)).filter(
      (b) => b.teamId === TEAM,
    ).length === 1,
  );

  const vacant = await bridges.settleConnect({
    ownerSub: OWNER,
    agentId: OTHER_AGENT,
    teamId: TEAM,
    dmChannelId: DM,
    slackUserId: USER,
    insertEmailLink: false,
  });
  check(
    "a second agent joins beside the default without taking it",
    vacant.ok && vacant.binding.created && !vacant.binding.isDefault,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: two connects can claim at the same moment, and
   * exactly one of them may post; the greeting columns and the claim token are
   * what make that true under real SQL rather than in one process's memory. */
  const claims = await Promise.all([
    bridges.claimHello(AGENT, TEAM, DM, USER),
    bridges.claimHello(AGENT, TEAM, DM, USER),
    bridges.claimHello(AGENT, TEAM, DM, USER),
  ]);
  const winners = claims.filter((token) => token !== null);
  check(
    "concurrent connects win the greeting exactly once",
    winners.length === 1,
    JSON.stringify(claims),
  );
  const winner = winners[0]!;
  check(
    "a claim that lost cannot record the greeting",
    (await Promise.all([
      bridges.recordHello(AGENT, TEAM, DM, USER, "not-the-token"),
      bridges.releaseHello(AGENT, TEAM, DM, USER, "not-the-token"),
    ])).every((applied) => applied === false),
  );
  check(
    "the winning claim records it",
    (await bridges.recordHello(AGENT, TEAM, DM, USER, winner)) === true,
  );
  check(
    "a recorded greeting is never repeated",
    (await bridges.claimHello(AGENT, TEAM, DM, USER)) === null,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: a claim nobody finished goes stale, and the
   * attempt that takes it over owns the bookkeeping — the earlier sender can
   * neither record nor release the greeting any more. */
  await db.execute(
    sql`update slack_dm_bridges set hello_posted_at = null, hello_claim_token = 'stale-token',
        hello_claimed_at = now() - interval '10 minutes'
      where agent_id = ${AGENT} and team_id = ${TEAM} and dm_channel_id = ${DM}`,
  );
  const takenOver = await bridges.claimHello(AGENT, TEAM, DM, USER);
  check("a stale claim is taken over", takenOver !== null && takenOver !== "stale-token");
  check(
    "the superseded sender cannot record its late success",
    (await bridges.recordHello(AGENT, TEAM, DM, USER, "stale-token")) === false,
  );
  check(
    "nor release the new claim",
    (await bridges.releaseHello(AGENT, TEAM, DM, USER, "stale-token")) === false,
  );
  check(
    "and the new claim still owns the greeting",
    (await bridges.recordHello(AGENT, TEAM, DM, USER, takenOver!)) === true,
  );

  const revokeGeneration = (await bridges.find(AGENT, TEAM, DM))!.generation;
  const revoked = await bridges.revokeBridge({
    agentId: AGENT,
    teamId: TEAM,
    dmChannelId: DM,
    slackUserId: USER,
    ownerSub: OWNER,
    generation: revokeGeneration,
  });
  check(
    "a revoke releases the binding, its threads and the email link",
    revoked.outcome === "revoked" && revoked.linksRemoved === 0,
    JSON.stringify(revoked),
  );
  check(
    "and the record says so",
    (await bridges.find(AGENT, TEAM, DM))?.state === "revoked",
  );
  check(
    "a revoked record keeps blocking",
    (await bridges.blocked(AGENT, TEAM, DM)) === true,
  );
  check(
    "a stale revoke deletes nothing",
    (await bridges.revokeBridge({
      agentId: AGENT,
      teamId: TEAM,
      dmChannelId: DM,
      slackUserId: USER,
      ownerSub: OWNER,
      generation: revokeGeneration,
    })).outcome === "superseded",
  );

  /* TEST_SCENARIO: a revoke read at one generation, a connect that opens the
   * next, and the revoke then running. This is sequential on purpose: the
   * transaction under the lock is what closes the window, so what is asserted
   * here is that a revoke carrying a stale generation deletes nothing. */
  const reconnect = await bridges.settleConnect({
    ownerSub: OWNER,
    agentId: AGENT,
    teamId: TEAM,
    dmChannelId: DM,
    slackUserId: USER,
    insertEmailLink: false,
  });
  check(
    "a new connect reopens the same record at a new generation",
    reconnect.ok &&
      !reconnect.bridge.created &&
      reconnect.bridge.generation > revokeGeneration &&
      (await bridges.blocked(AGENT, TEAM, DM)) === false,
  );
  const staleRevoke = await bridges.revokeBridge({
    agentId: AGENT,
    teamId: TEAM,
    dmChannelId: DM,
    slackUserId: USER,
    ownerSub: OWNER,
    generation: revokeGeneration,
  });
  check(
    "a revoke read before a reconnect deletes nothing of it",
    staleRevoke.outcome === "superseded" &&
      (await bridges.bindingsInConversation(TEAM, DM)).some(
        (binding) => binding.agentId === AGENT,
      ) &&
      (await bridges.find(AGENT, TEAM, DM))?.state === "active",
  );

  /* UNIT_BOUNDARY_DESCRIPTION: a sign-in that proves a different owner retires
   * the previous owner's Bridge in the same transaction, so the DM can no
   * longer reach their Agent even if the sign-in waited for a connect to
   * commit; the same owner signing in again leaves it working. */
  const reassign = createDb(url, { poolMax: 1 });
  const reassignLinks = upsertIdentityLink(reassign.db);
  await reassignLinks("slack", USER, OTHER_OWNER, TEAM);
  check(
    "a sign-in for another owner closes the previous owner's Bridge",
    (await bridges.find(AGENT, TEAM, DM))?.state === "revoking",
  );
  check(
    "and the DM stops admitting turns",
    (await bridges.blocked(AGENT, TEAM, DM)) === true,
  );

  await bridges.settleConnect({
    ownerSub: OTHER_OWNER,
    agentId: AGENT,
    teamId: TEAM,
    dmChannelId: DM,
    slackUserId: USER,
    insertEmailLink: false,
  });
  await reassignLinks("slack", USER, OTHER_OWNER, TEAM);
  check(
    "a sign-in by the same owner leaves the Bridge working",
    (await bridges.find(AGENT, TEAM, DM))?.state === "active",
  );

  /* UNIT_BOUNDARY_DESCRIPTION: a greeting claimed before a revoke must not be
   * able to finish against the generation a later connect opened. The reopen
   * clears the claim token, so a completion carrying the old one is refused
   * even in the window before the new generation claims its own greeting. */
  const pending = await bridges.claimHello(AGENT, TEAM, DM, USER);
  await bridges.revokeBridge({
    agentId: AGENT,
    teamId: TEAM,
    dmChannelId: DM,
    slackUserId: USER,
    ownerSub: OTHER_OWNER,
    generation: (await bridges.find(AGENT, TEAM, DM))!.generation,
  });
  const reopened = await bridges.settleConnect({
    ownerSub: OTHER_OWNER,
    agentId: AGENT,
    teamId: TEAM,
    dmChannelId: DM,
    slackUserId: USER,
    insertEmailLink: false,
  });
  check(
    "a reopen clears the claim a revoke interrupted",
    pending !== null &&
      reopened.ok &&
      (await bridges.find(AGENT, TEAM, DM))?.helloClaimToken === null,
  );
  check(
    "and the late completion of that claim is refused",
    pending !== null &&
      (await bridges.recordHello(AGENT, TEAM, DM, USER, pending)) === false,
  );
  check(
    "while the reopened generation can greet",
    (await bridges.claimHello(AGENT, TEAM, DM, USER)) !== null,
  );

  /* TEST_SCENARIO: a concurrency smoke check rather than a forced barrier —
   * five rounds start each of the two in turn, which raises the chance of the
   * interleaving without pinning it. Whichever commits first, a record must
   * never be `active` for an owner the link no longer names. */
  let unsafe = 0;
  for (let round = 0; round < 5; round += 1) {
    await reassignLinks("slack", USER, OWNER, TEAM);
    const connect = () =>
      bridges.settleConnect({
        ownerSub: OWNER,
        agentId: AGENT,
        teamId: TEAM,
        dmChannelId: DM,
        slackUserId: USER,
        insertEmailLink: false,
      });
    const signIn = () => reassignLinks("slack", USER, OTHER_OWNER, TEAM);
    const both =
      round % 2 === 0
        ? await Promise.all([connect(), signIn()])
        : await Promise.all([signIn(), connect()]);
    void both;
    const link = await identity.find("slack", USER);
    const record = await bridges.find(AGENT, TEAM, DM);
    if (record?.state === "active" && record.ownerSub !== link?.keycloakSub)
      unsafe += 1;
  }
  check(
    "a sign-in racing a connect never leaves another owner's Bridge open",
    unsafe === 0,
  );

  /* TEST_SCENARIO: another smoke check, for the race that has no row to lock —
   * a connect inserting the first link while a sign-in proves who the person
   * is. Rounds alternate which one starts; after both, an active record must
   * belong to the owner the link actually names. */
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
        ownerSub: OWNER,
        agentId: RACE_AGENT,
        teamId: TEAM,
        dmChannelId: DM,
        slackUserId: RACE_USER,
        insertEmailLink: true,
      });
    const prove = () => reassignLinks("slack", RACE_USER, OTHER_OWNER, TEAM);
    const both =
      round % 2 === 0
        ? await Promise.all([connect(), prove()])
        : await Promise.all([prove(), connect()]);
    void both;
    const link = await identity.find("slack", RACE_USER);
    const record = await bridges.find(RACE_AGENT, TEAM, DM);
    if (record?.state === "active" && record.ownerSub !== link?.keycloakSub)
      wrongOwner += 1;
  }
  check(
    "a sign-in racing the first link never leaves another owner's Bridge open",
    wrongOwner === 0,
  );
  await reassign.sql.end({ timeout: 5 });

  /* TEST_SCENARIO: AC-47/AC-48/whispers — Disconnect on the Home tab, as one
   * transaction: two owners' Agents bound to one DM both lose it, the clicker's
   * link in this workspace goes and the mark is written, while a colleague's
   * link in the same workspace, a legacy link that recorded none, another
   * workspace's binding of the same conversation id and every channel binding
   * stay exactly as they are. The DM's own Bridge record is deleted rather than
   * released, because a released record would refuse that Agent's whispers and
   * its other DMs. */
  await identity.insert("slack", OPT_OUT_USER, OWNER, TEAM);
  await identity.insert("slack", COLLEAGUE_USER, COLLEAGUE_OWNER, TEAM);
  await identity.insert("slack", LEGACY_USER, OTHER_OWNER, undefined);
  await bridges.settleConnect({
    ownerSub: OWNER,
    agentId: AGENT,
    teamId: TEAM,
    dmChannelId: OPT_OUT_DM,
    slackUserId: OPT_OUT_USER,
    insertEmailLink: false,
  });
  await db.execute(
    sql`insert into channels (agent_id, owner, type, config) values (${COLLEAGUE_AGENT}, ${COLLEAGUE_OWNER}, 'slack', ${sql`jsonb_build_object('teamId', cast(${TEAM} as text), 'slackChannelId', cast(${OPT_OUT_DM} as text))`})`,
  );
  await db.execute(
    sql`insert into channels (agent_id, owner, type, config) values (${AGENT}, ${OWNER}, 'slack', ${sql`jsonb_build_object('teamId', cast(${TEAM} as text), 'slackChannelId', cast(${OPT_OUT_CHANNEL} as text))`})`,
  );
  /* UNIT_BOUNDARY_DESCRIPTION: a second Agent's own Bridge in another workspace,
   * so "never other records" is checked against a record that exists. */
  await identity.insert("slack", OTHER_USER, OTHER_OWNER, OTHER_TEAM);
  await bridges.settleConnect({
    ownerSub: OTHER_OWNER,
    agentId: OTHER_AGENT,
    teamId: OTHER_TEAM,
    dmChannelId: OPT_OUT_DM,
    slackUserId: OTHER_USER,
    insertEmailLink: false,
  });
  await db.execute(
    sql`insert into slack_owned_threads (channel_id, thread_ts, team_id, agent_id, session_id, first_line, delivered_up_to) values (${OPT_OUT_DM}, '1.1', ${TEAM}, ${AGENT}, 's-1', 'hi', '1.1')`,
  );

  await bridges.disconnectDm({
    teamId: TEAM,
    dmChannelId: OPT_OUT_DM,
    slackUserId: OPT_OUT_USER,
    ownerSub: OWNER,
  });

  const leftInDm = (await findSlackBindingsByChannelId(db)(OPT_OUT_DM)).filter(
    (binding) => binding.teamId === TEAM,
  );
  check(
    "a Disconnect releases both owners' Agents from the DM",
    leftInDm.length === 0,
    JSON.stringify(leftInDm),
  );
  check(
    "and the clicker's link in this workspace is gone",
    (await identity.find("slack", OPT_OUT_USER)) === null,
  );
  check(
    "while a colleague's link in the same workspace survives",
    (await identity.find("slack", COLLEAGUE_USER))?.keycloakSub ===
      COLLEAGUE_OWNER,
  );
  check(
    "and a legacy link that recorded no workspace survives too",
    (await identity.find("slack", LEGACY_USER))?.keycloakSub === OTHER_OWNER,
  );
  check(
    "the mark is written",
    await bridges.optedOut(TEAM, OPT_OUT_USER),
  );
  check(
    "the DM's Bridge record is gone rather than left refusing the Agent everywhere",
    (await bridges.find(AGENT, TEAM, OPT_OUT_DM)) === null &&
      (await bridges.blocked(AGENT, TEAM, OPT_OUT_DM)) === false,
  );
  check(
    "another workspace's Bridge of the same conversation id is untouched",
    (await bridges.find(OTHER_AGENT, OTHER_TEAM, OPT_OUT_DM))?.state ===
      "active",
  );
  const threadsLeft = await db.execute(
    sql`select 1 from slack_owned_threads where channel_id = ${OPT_OUT_DM} and team_id = ${TEAM}`,
  );
  check(
    "the threads its Sessions owned there are gone",
    threadsLeft.length === 0,
  );
  check(
    "a channel binding of the same workspace is untouched",
    (await findSlackBindingsByChannelId(db)(OPT_OUT_CHANNEL)).length === 1,
  );
  check(
    "and another workspace's binding of the same conversation id too",
    (await findSlackBindingsByChannelId(db)(OPT_OUT_DM)).filter(
      (binding) => binding.teamId === OTHER_TEAM,
    ).length === 1,
  );

  /* TEST_SCENARIO: the write proves the workspace inside its own transaction —
   * a sign-in that moved the same Slack person and the same subject to another
   * workspace between the page and the write changes nothing here. */
  await identity.upsert("slack", LEGACY_USER, OTHER_OWNER, OTHER_TEAM);
  const movedAway = await bridges
    .disconnectDm({
      teamId: TEAM,
      dmChannelId: OPT_OUT_CHANNEL,
      slackUserId: LEGACY_USER,
      ownerSub: OTHER_OWNER,
    })
    .then(() => "ran")
    .catch(() => "refused");
  check(
    "a link that names another workspace closes nothing",
    movedAway === "refused" &&
      (await identity.find("slack", LEGACY_USER))?.teamId === OTHER_TEAM &&
      (await findSlackBindingsByChannelId(db)(OPT_OUT_CHANNEL)).length === 1,
  );

  /* TEST_SCENARIO: AC-49 — the mark refuses a pairing while it stands, and the
   * Get started bind the person completes into that DM is what clears it: it
   * proves the person again, clears only the mark it saw, and reopens only the
   * assistant's own record of that DM. */
  const refusedSettle = await bridges.settleConnect({
    ownerSub: OWNER,
    agentId: AGENT,
    teamId: TEAM,
    dmChannelId: OPT_OUT_DM,
    slackUserId: OPT_OUT_USER,
    insertEmailLink: false,
  });
  check(
    "a pairing is refused while the mark stands and writes nothing",
    !refusedSettle.ok &&
      refusedSettle.code === "opted-out" &&
      (await bridges.bindingsInConversation(TEAM, OPT_OUT_DM)).length === 0,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: a bind whose flow can no longer prove the person
   * clears nothing: the mark is still there afterwards. */
  const stale = await db.transaction((tx) =>
    bridges.reconnectDm(tx, {
      agentId: AGENT,
      teamId: TEAM,
      dmChannelId: OPT_OUT_DM,
      slackUserId: OPT_OUT_USER,
      ownerSub: OWNER,
    }),
  );
  check(
    "a bind that cannot prove the person clears no mark",
    stale === "stale" && (await bridges.optedOut(TEAM, OPT_OUT_USER)) === true,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: an independent revoke is not undone by a bind
   * that saw no mark: with the opt-out table empty, the record the in-chat
   * command released stays released. */
  await identity.insert("slack", COLLEAGUE_USER, COLLEAGUE_OWNER, TEAM);
  await bridges.settleConnect({
    ownerSub: COLLEAGUE_OWNER,
    agentId: COLLEAGUE_AGENT,
    teamId: TEAM,
    dmChannelId: OPT_OUT_CHANNEL,
    slackUserId: COLLEAGUE_USER,
    insertEmailLink: false,
  });
  await bridges.revokeBridge({
    agentId: COLLEAGUE_AGENT,
    teamId: TEAM,
    dmChannelId: OPT_OUT_CHANNEL,
    slackUserId: COLLEAGUE_USER,
    ownerSub: COLLEAGUE_OWNER,
    generation: (await bridges.find(COLLEAGUE_AGENT, TEAM, OPT_OUT_CHANNEL))!
      .generation,
  });
  const unmarked = await db.transaction((tx) =>
    bridges.reconnectDm(tx, {
      agentId: COLLEAGUE_AGENT,
      teamId: TEAM,
      dmChannelId: OPT_OUT_CHANNEL,
      slackUserId: COLLEAGUE_USER,
      ownerSub: COLLEAGUE_OWNER,
    }),
  );
  check(
    "a bind with no mark behind it leaves an independently revoked record released",
    unmarked === "none" &&
      (await bridges.find(COLLEAGUE_AGENT, TEAM, OPT_OUT_CHANNEL))?.state ===
        "revoked",
  );

  /* UNIT_BOUNDARY_DESCRIPTION: and when the person does have a mark, the same
   * bind is the one that clears it and reopens the assistant's own record — its
   * greeting state reset, no other record of that DM touched. */
  await db.execute(
    sql`insert into slack_dm_opt_outs (team_id, slack_user_id) values (${TEAM}, ${COLLEAGUE_USER})`,
  );
  const rejoined = await db.transaction((tx) =>
    bridges.reconnectDm(tx, {
      agentId: COLLEAGUE_AGENT,
      teamId: TEAM,
      dmChannelId: OPT_OUT_CHANNEL,
      slackUserId: COLLEAGUE_USER,
      ownerSub: COLLEAGUE_OWNER,
    }),
  );
  check(
    "a bind that saw a mark clears it and reopens that Agent's record",
    rejoined === "reopened" &&
      (await bridges.optedOut(TEAM, COLLEAGUE_USER)) === false &&
      (await bridges.find(COLLEAGUE_AGENT, TEAM, OPT_OUT_CHANNEL))?.state ===
        "active",
  );
  check(
    "so the reopened DM can greet again",
    (await bridges.claimHello(
      COLLEAGUE_AGENT,
      TEAM,
      OPT_OUT_CHANNEL,
      COLLEAGUE_USER,
    )) !== null,
  );
  await db.execute(
    sql`delete from slack_dm_opt_outs where slack_user_id = ${COLLEAGUE_USER}`,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: the Get started sign-in writes the link and
   * nothing else, so a sign-in on its own leaves the mark standing; the bind that
   * completes it is what clears the mark. */
  await identity.upsert("slack", OPT_OUT_USER, OWNER, TEAM);
  check(
    "a Get started sign-in alone clears no mark",
    (await bridges.optedOut(TEAM, OPT_OUT_USER)) === true,
  );
  await db.transaction((tx) =>
    bridges.reconnectDm(tx, {
      agentId: AGENT,
      teamId: TEAM,
      dmChannelId: OPT_OUT_DM,
      slackUserId: OPT_OUT_USER,
      ownerSub: OWNER,
    }),
  );
  check(
    "a Get started bind with a current link clears the mark",
    (await bridges.optedOut(TEAM, OPT_OUT_USER)) === false,
  );
  const afterReconnect = await bridges.settleConnect({
    ownerSub: OWNER,
    agentId: AGENT,
    teamId: TEAM,
    dmChannelId: OPT_OUT_DM,
    slackUserId: OPT_OUT_USER,
    insertEmailLink: false,
  });
  check(
    "and the next connect settles as it did before the mark",
    afterReconnect.ok && afterReconnect.bridge.created,
  );
}

await main()
  .catch((cause) => {
    failures.push(
      `the run stopped: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  })
  .then(async () => {
    await cleanup().catch(() => {});
    process.stdout.write(
      `\n${checked - failures.length}/${checked} checks passed\n`,
    );
    if (failures.length > 0) {
      process.stderr.write(
        `\nfailures:\n${failures.map((f) => `  - ${f}`).join("\n")}\n`,
      );
      process.exitCode = 1;
    }
  })
  .finally(async () => {
    await client.end({ timeout: 5 });
  });
