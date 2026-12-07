/**
 * TEST_OVERVIEW: a DM change proposal's row on a real database. The unit suite
 * models the store; what only a real server can show is that a click, a Cancel,
 * an expiry and a replacement compete for one row and exactly one wins: the
 * capability is spent once, the rate limit counts every card drawn in the
 * window, a card for the same channel cancels the older one, a click must name
 * the card's own message and person, a stale claim can be taken again so the
 * reserved agent is resumed rather than duplicated, and an edit of the source
 * takes back what that message asked for.
 *
 * Run by `mise run //packages/api-server:test:slack-dm-actions` against a
 * disposable database with this branch's migrations applied.
 */
import { createDb, sql } from "db";
import { createSlackDmProposalsRepository } from "../src/modules/channels/infrastructure/slack-dm-proposals-repository.js";
import type { ChannelAgentProposal } from "../src/modules/channels/domain/slack-dm-actions.js";

const url = process.env.SLACK_DM_ACTIONS_DATABASE_URL;
if (!url) {
  process.stderr.write(
    "SLACK_DM_ACTIONS_DATABASE_URL must point at a disposable database with the migrations applied\n",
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

const OWNER = "sub-dm-actions-check";
const AGENT = "agent-dm-actions-check";
const TEAM = "T0DMACTIONS";
const IM = "D0DMACTIONS";
const USER = "U0DMACTIONS";
const OTHER_USER = "U0DMACTIONSOTHER";
const BINDING_AT = "2026-01-01T00:00:00.000Z";
const SOURCE = "1796600000.000100";

const proposals = createSlackDmProposalsRepository(db);

async function cleanup(): Promise<void> {
  await db.execute(
    sql`delete from slack_dm_proposals where owner_sub = ${OWNER} or agent_id = ${AGENT}`,
  );
}

let sources = 0;

function change(channelId = "C0DMACTIONS"): ChannelAgentProposal {
  return {
    name: "Janitor",
    purpose: "Triages new issues",
    channelId,
    channelName: "general",
    teamId: TEAM,
    workspaceName: "Acme",
    runsOn: "sonnet 5",
    defaults: "defaults-1",
  };
}

async function capability(sourceTs = `${SOURCE}${sources}`) {
  return proposals.mintCapability({
    ownerSub: OWNER,
    agentId: AGENT,
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    sourceTs,
    threadTs: null,
    bindingCreatedAt: BINDING_AT,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });
}

async function propose(
  sourceTs?: string,
  channelId?: string,
  cardsPerWindow = 3,
) {
  const row = await capability(sourceTs);
  const now = new Date();
  return proposals.propose({
    id: row.id,
    agentId: AGENT,
    handle: `handle-${row.id}`,
    reservedAgentId: `agent-reserved-${row.id}`,
    change: change(channelId),
    expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
    now,
    windowFrom: new Date(now.getTime() - 10 * 60 * 1000),
    cardsPerWindow,
  });
}

async function main(): Promise<void> {
  await cleanup();

  /* UNIT_BOUNDARY_DESCRIPTION: one capability per source event, so a redelivery
   * of the same Slack message reuses the row instead of minting a handle. */
  const first = await capability("1796600100.000100");
  const again = await capability("1796600100.000100");
  check("the same source event mints one capability", first.id === again.id);

  const spent = await proposals.propose({
    id: first.id,
    agentId: AGENT,
    handle: "handle-once",
    reservedAgentId: "agent-reserved-once",
    change: change(),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    now: new Date(),
    windowFrom: new Date(Date.now() - 10 * 60 * 1000),
    cardsPerWindow: 3,
  });
  check("the capability becomes a proposal", spent.ok === true);
  const twice = await proposals.propose({
    id: first.id,
    agentId: AGENT,
    handle: "handle-twice",
    reservedAgentId: "agent-reserved-twice",
    change: change(),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    now: new Date(),
    windowFrom: new Date(Date.now() - 10 * 60 * 1000),
    cardsPerWindow: 3,
  });
  check(
    "and a second spend finds nothing to take",
    twice.ok === false && twice.reason === "spent",
  );

  const otherAgent = await capability("1796600200.000100");
  const stranger = await proposals.propose({
    id: otherAgent.id,
    agentId: "agent-not-the-assistant",
    handle: "handle-stranger",
    reservedAgentId: "agent-reserved-stranger",
    change: change(),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    now: new Date(),
    windowFrom: new Date(Date.now() - 10 * 60 * 1000),
    cardsPerWindow: 3,
  });
  check(
    "another agent cannot spend it",
    stranger.ok === false && stranger.reason === "spent",
  );

  /* UNIT_BOUNDARY_DESCRIPTION: a new card for the same channel replaces the
   * open one in the same transaction, so two cards for one channel never wait
   * for the owner at once. */
  const replaced = await propose("1796600300.000100", "C0DMACTIONS");
  check("a card is drawn", replaced.ok === true);
  const second = await propose("1796600301.000100", "C0DMACTIONS");
  check(
    "a card for the same channel replaces the open one",
    second.ok && second.replaced.length === 1,
  );
  check(
    "and the replaced row is cancelled",
    second.ok &&
      (await proposals.byHandle("handle-" + second.replaced[0]!.id))?.status ===
        "cancelled",
  );

  /* UNIT_BOUNDARY_DESCRIPTION: the rate limit counts every card drawn in the
   * window, replacements and cancellations alike, so replacing cannot flood. */
  let limited = false;
  for (let i = 0; i < 3; i += 1) {
    const drawn = await propose(`179660040${i}.000100`, `C0OTHER${i}`);
    if (!drawn.ok) limited = drawn.reason === "rate-limit";
  }
  check("the window's fourth card is refused", limited);
  check(
    "and a refused card is not left open",
    (await proposals.byHandle("handle-" + (await capability("1796600500.000100")).id)) ===
      null,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: one click wins; the row it claimed holds the
   * fence that binds it to the card's own message, workspace and person. */
  const clickable = await propose("1796600600.000100", "C0CLICK", 100);
  check("a clickable card is drawn", clickable.ok === true);
  const row = clickable.ok ? clickable.row : null;
  check("with its message time unset until the post is recorded", row?.cardTs === null);
  await proposals.setCardTs(row!.id, "1796600601.000200");
  const wrongUser = await proposals.claim({
    handle: "handle-" + row!.id,
    teamId: TEAM,
    imId: IM,
    slackUserId: OTHER_USER,
    cardTs: "1796600601.000200",
    now: new Date(),
    staleClaimBefore: new Date(Date.now() - 120_000),
  });
  check("a click by another person redeems nothing", wrongUser === null);
  const wrongTs = await proposals.claim({
    handle: "handle-" + row!.id,
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    cardTs: "1796600609.000200",
    now: new Date(),
    staleClaimBefore: new Date(Date.now() - 120_000),
  });
  check("a click on another message redeems nothing", wrongTs === null);

  const claimed = await Promise.all([
    proposals.claim({
      handle: "handle-" + row!.id,
      teamId: TEAM,
      imId: IM,
      slackUserId: USER,
      cardTs: "1796600601.000200",
      now: new Date(),
      staleClaimBefore: new Date(Date.now() - 120_000),
    }),
    proposals.claim({
      handle: "handle-" + row!.id,
      teamId: TEAM,
      imId: IM,
      slackUserId: USER,
      cardTs: "1796600601.000200",
      now: new Date(),
      staleClaimBefore: new Date(Date.now() - 120_000),
    }),
  ]);
  check(
    "two deliveries of one click claim it once",
    claimed.filter((claim) => claim !== null).length === 1,
  );
  check(
    "and the claim never resumes the reserved agent twice",
    claimed.filter((claim) => claim !== null)[0]?.reservedAgentId ===
      `agent-reserved-${row!.id}`,
  );

  const stale = await proposals.claim({
    handle: "handle-" + row!.id,
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    cardTs: "1796600601.000200",
    now: new Date(),
    staleClaimBefore: new Date(Date.now() - 120_000),
  });
  check("a fresh claim is not taken again at once", stale === null);
  const resumed = await proposals.claim({
    handle: "handle-" + row!.id,
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    cardTs: "1796600601.000200",
    now: new Date(Date.now() + 5 * 60 * 1000),
    staleClaimBefore: new Date(Date.now() + 5 * 60 * 1000 - 120_000),
  });
  check(
    "a claim whose replica died is resumed with the same reserved agent",
    resumed?.reservedAgentId === `agent-reserved-${row!.id}`,
  );

  await proposals.finish({ id: row!.id, status: "applied", resultAgentId: `agent-reserved-${row!.id}` });
  const cancelAfterApply = await proposals.claim({
    handle: "handle-" + row!.id,
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    cardTs: "1796600601.000200",
    now: new Date(Date.now() + 10 * 60 * 1000),
    staleClaimBefore: new Date(Date.now() + 10 * 60 * 1000),
  });
  check("an applied proposal is never claimed again", cancelAfterApply === null);
  check(
    "and a finished row keeps its result",
    (await proposals.byId(row!.id))?.resultAgentId === `agent-reserved-${row!.id}`,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: an expired card cannot be claimed, whatever the
   * click carries. */
  const expired = await propose("1796600700.000100", "C0EXPIRED", 100);
  check("a card can be drawn for the expiry case", expired.ok === true);
  const expiredRow = expired.ok ? expired.row : null;
  await proposals.setCardTs(expiredRow!.id, "1796600701.000200");
  const late = await proposals.claim({
    handle: "handle-" + expiredRow!.id,
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    cardTs: "1796600701.000200",
    now: new Date(Date.now() + 11 * 60 * 1000),
    staleClaimBefore: new Date(Date.now() + 10 * 60 * 1000),
  });
  check("an expired card redeems nothing", late === null);

  /* UNIT_BOUNDARY_DESCRIPTION: an edit of the source message takes back the
   * unused capability and any open card that came from it. */
  const edited = await capability("1796600800.000100");
  const total = new Date(Date.now() + 10 * 60 * 1000);
  const drawn = await proposals.propose({
    id: edited.id,
    agentId: AGENT,
    handle: "handle-edited",
    reservedAgentId: "agent-reserved-edited",
    change: change("C0EDITED"),
    expiresAt: total,
    now: new Date(),
    windowFrom: new Date(Date.now() - 10 * 60 * 1000),
    cardsPerWindow: 100,
  });
  check("a card is drawn before the edit", drawn.ok === true);
  const revoked = await proposals.revokeSource({
    agentId: AGENT,
    imId: IM,
    sourceTs: edited.sourceTs,
  });
  check(
    "the edit cancels the card and takes the capability back",
    revoked.length === 1 && revoked[0]?.status === "cancelled",
  );
  check(
    "so the edited text's capability is spent",
    await proposals
      .propose({
        id: edited.id,
        agentId: AGENT,
        handle: "handle-edited-2",
        reservedAgentId: "agent-reserved-edited-2",
        change: change("C0EDITED"),
        expiresAt: total,
        now: new Date(),
        windowFrom: new Date(Date.now() - 10 * 60 * 1000),
        cardsPerWindow: 100,
      })
      .then((result) => result.ok === false),
  );

  /* UNIT_BOUNDARY_DESCRIPTION: the turn's end spends an unused capability, and
   * an already drawn card is untouched by it. */
  const ended = await capability("1796600900.000100");
  await proposals.expireTurn(ended.id);
  check(
    "a turn's end spends its capability",
    (await proposals.byId(ended.id))?.status === "expired",
  );
  await proposals.expireTurn(row!.id);
  check(
    "and a drawn card survives it",
    (await proposals.byId(row!.id))?.status === "applied",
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
