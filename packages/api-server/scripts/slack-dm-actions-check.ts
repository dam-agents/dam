/**
 * TEST_OVERVIEW: a DM change proposal's row on a real database. The unit suite
 * models the store; what only a real server can show is that one source message
 * mints one capability, ever, that an edit is refused and a redelivery after
 * consumption cannot reissue it, that the rate window counts reservations rather
 * than eligibility rows and serialises distinct sources of one DM, that the
 * first click persists its answer and a takeover can only resume it, that the
 * claim token fences an old executor, that an applied row is never claimed
 * again, that an expiry is the database's clock, and that the retention sweep
 * removes a row past its day.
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

const { db, sql: client } = createDb(url, { poolMax: 8 });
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
const LINK_AT = "2026-01-01T00:00:00.000Z";
const BINDING_AT = "2026-01-02T00:00:00.000Z";
const EPOCH = "epoch-check";

const proposals = createSlackDmProposalsRepository(db);

async function cleanup(): Promise<void> {
  await db.execute(
    sql`delete from slack_dm_proposals where owner_sub = ${OWNER} or agent_id = ${AGENT}`,
  );
}

function change(channelId = "C0DMACTIONS"): ChannelAgentProposal {
  return {
    name: "Janitor",
    purpose: "Triages new issues",
    channelId,
    channelName: "general",
    teamId: TEAM,
    workspaceName: "Acme",
    plan: {
      harness: "claude-code",
      model: "sonnet-5",
      settings: null,
      providerConnectionId: "conn-provider",
      connectionIds: ["conn-provider", "conn-platform"],
      runsOn: "claude-code sonnet-5",
    },
    planFingerprint: "fingerprint-1",
  };
}

let sources = 0;

function source(): string {
  sources += 1;
  return `17966000${sources.toString().padStart(2, "0")}.000100`;
}

async function capability(sourceTs: string, revision = "revision-1") {
  return proposals.mintCapability({
    ownerSub: OWNER,
    agentId: AGENT,
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    sourceTs,
    revision,
    threadTs: null,
    bindingCreatedAt: BINDING_AT,
    linkCreatedAt: LINK_AT,
    epoch: EPOCH,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });
}

async function propose(
  sourceTs: string,
  channelId?: string,
  cardsPerWindow = 3,
) {
  const minted = await capability(sourceTs);
  if (!minted.ok) return { ok: false as const, reason: "mint" as const };
  return proposals.propose({
    id: minted.row.id,
    agentId: AGENT,
    handle: `handle-${minted.row.id}`,
    reservedAgentId: `agent-reserved-${minted.row.id}`,
    change: change(channelId),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    windowFrom: new Date(Date.now() - 10 * 60 * 1000),
    cardsPerWindow,
  });
}

async function main(): Promise<void> {
  await cleanup();

  /* UNIT_BOUNDARY_DESCRIPTION: one row per source message, ever. */
  const one = await capability("1796600100.000100");
  const again = await capability("1796600100.000100");
  check(
    "the same source and text mint one capability",
    one.ok && again.ok && one.row.id === again.row.id,
  );
  const edited = await capability("1796600100.000100", "revision-2");
  check(
    "an edited source is refused",
    edited.ok === false && edited.reason === "edited",
  );

  check("the capability is drawn into a proposal", (await propose("1796600100.000100")).ok === true);
  const reissued = await capability("1796600100.000100");
  check(
    "a spent source cannot be reissued",
    reissued.ok === false && reissued.reason === "reissued",
  );
  check(
    "and a second spend finds nothing to take",
    (await propose("1796600100.000100")).ok === false,
  );

  const otherAgent = await capability("1796600200.000100");
  check(
    "a capability belongs to one agent",
    otherAgent.ok === true &&
      (
        await proposals.propose({
          id: otherAgent.row.id,
          agentId: "agent-not-the-assistant",
          handle: "handle-stranger",
          reservedAgentId: "agent-reserved-stranger",
          change: change(),
          expiresAt: new Date(Date.now() + 60_000),
          windowFrom: new Date(Date.now() - 60_000),
          cardsPerWindow: 100,
        })
      ).ok === false,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: the window counts reservations, so a refused
   * attempt adds no row and leaves its capability intact. */
  await cleanup();
  const rate: boolean[] = [];
  for (let i = 0; i < 4; i += 1)
    rate.push((await propose(`17966003${i}0.000100`, `C0RATE${i}`)).ok);
  check(
    "the window's fourth reservation is refused",
    rate.filter(Boolean).length === 3 && rate[3] === false,
  );
  const afterLimit = await capability("1796600399.000100");
  check(
    "a refused attempt leaves its capability open and adds no row",
    afterLimit.ok === true &&
      afterLimit.row.status === "open" &&
      afterLimit.row.proposedAt === null,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: distinct sources of one DM serialize, so a burst
   * cannot slip past the window between two transactions. */
  await cleanup();
  const burst = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      propose(`17966004${i}0.000100`, `C0BURST${i}`),
    ),
  );
  check(
    "six reservations at once leave three cards",
    burst.filter((result) => result.ok).length === 3,
    JSON.stringify(burst.map((result) => (result.ok ? "ok" : result.reason))),
  );

  /* UNIT_BOUNDARY_DESCRIPTION: a card cancels the older one for its channel. */
  await cleanup();
  const first = await propose("1796600500.000100", "C0REPLACE");
  const second = await propose("1796600501.000100", "C0REPLACE");
  check(
    "a card for the same channel replaces the open one",
    first.ok && second.ok && second.replaced.length === 1,
  );
  check(
    "and the replaced row is cancelled",
    second.ok &&
      (await proposals.byId(second.replaced[0]!.id))?.status === "cancelled",
  );

  /* UNIT_BOUNDARY_DESCRIPTION: the click binds to the card it was posted as. */
  await cleanup();
  const clickable = await propose("1796600600.000100", "C0CLICK");
  check("a clickable card is drawn", clickable.ok === true);
  const row = clickable.ok ? clickable.row : null;
  check(
    "with no message time until the post is recorded",
    row?.cardTs === null,
  );
  check(
    "and the recording lands only while it is open",
    (await proposals.setCardTsIfOpen(row!.id, "1796600601.000200")) === true &&
      (await proposals.setCardTsIfOpen(row!.id, "1796600602.000200")) === false,
  );
  const claim = (answer: "confirm" | "cancel", overrides = {}) =>
    proposals.claim({
      handle: "handle-" + row!.id,
      answer,
      teamId: TEAM,
      imId: IM,
      slackUserId: USER,
      cardTs: "1796600601.000200",
      leaseMs: 120_000,
      ...overrides,
    });
  check(
    "another person redeems nothing",
    (await claim("confirm", { slackUserId: OTHER_USER })) === null,
  );
  check(
    "another message redeems nothing",
    (await claim("confirm", { cardTs: "1796600609.000200" })) === null,
  );
  const firstClick = await claim("confirm");
  check(
    "the first click records its answer",
    firstClick?.decision === "confirm" && firstClick.status === "claimed",
  );
  check(
    "and an overlapping click of the other answer changes nothing",
    (await claim("cancel")) === null,
  );
  check(
    "a fresh claim fences the previous executor out of finishing",
    (await proposals.finish({
      id: row!.id,
      token: "not-the-token",
      status: "failed",
      error: "revoked",
    })) === false,
  );
  check(
    "the executor that holds the claim finishes it",
    (await proposals.finish({
      id: row!.id,
      token: firstClick!.claimToken!,
      status: "applied",
    })) === true &&
      (await proposals.byId(row!.id))?.status === "applied",
  );
  check(
    "an applied row is never claimed again",
    (await claim("confirm", { leaseMs: 0 })) === null,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: a lease that ran out may be taken again to resume
   * the recorded answer, never to flip it, and only from its own token. */
  await cleanup();
  const stranded = await propose("1796600700.000100", "C0STRANDED");
  const strandedRow = stranded.ok ? stranded.row : null;
  await proposals.setCardTsIfOpen(strandedRow!.id, "1796600701.000200");
  const strandedClaim = await proposals.claim({
    handle: "handle-" + strandedRow!.id,
    answer: "confirm",
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    cardTs: "1796600701.000200",
    leaseMs: 120_000,
  });
  const resumed = await proposals.claim({
    handle: "handle-" + strandedRow!.id,
    answer: "confirm",
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    cardTs: "1796600701.000200",
    leaseMs: 0,
  });
  check(
    "a lease that ran out is taken again to resume its answer",
    resumed?.claimToken !== null && resumed?.claimToken !== strandedClaim?.claimToken,
  );
  check(
    "and the answer it resumes is the one first recorded",
    resumed?.decision === "confirm",
  );
  check(
    "the old executor's finish writes nothing",
    (await proposals.finish({
      id: strandedRow!.id,
      token: strandedClaim!.claimToken!,
      status: "failed",
    })) === false,
  );
  const flipped = await proposals.claim({
    handle: "handle-" + strandedRow!.id,
    answer: "cancel",
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    cardTs: "1796600701.000200",
    leaseMs: 0,
  });
  check("the other answer never flips it", flipped === null);
  const work = await proposals.recoverable(10, 0);
  check(
    "and recovery offers the row to finish",
    work.some((candidate) => candidate.id === strandedRow!.id),
  );
  check(
    "only while the token it saw is still the row's",
    (await proposals.takeOver(strandedRow!.id, "stale-token", "next-token")) ===
      null,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: an expiry is the database's clock, whatever time
   * the caller read before it waited on Slack. */
  await cleanup();
  const expiring = await propose("1796600800.000100", "C0EXPIRED", 100);
  const expiringRow = expiring.ok ? expiring.row : null;
  await proposals.setCardTsIfOpen(expiringRow!.id, "1796600801.000200");
  await db.execute(
    sql`update slack_dm_proposals set expires_at = now() - interval '1 second' where id = ${expiringRow!.id}`,
  );
  check(
    "an expired card redeems nothing",
    (await proposals.claim({
      handle: "handle-" + expiringRow!.id,
      answer: "confirm",
      teamId: TEAM,
      imId: IM,
      slackUserId: USER,
      cardTs: "1796600801.000200",
      leaseMs: 0,
    })) === null,
  );
  check(
    "and the sweep ends it",
    (await proposals.expireStale()) >= 1 &&
      (await proposals.byId(expiringRow!.id))?.status === "expired",
  );

  /* UNIT_BOUNDARY_DESCRIPTION: an edit or a delete of the source takes back what
   * it asked for, and the capability is spent with it. */
  await cleanup();
  const revocable = await propose("1796600900.000100", "C0EDIT");
  const revoked = revocable.ok
    ? await proposals.revokeSource({
        agentId: AGENT,
        imId: IM,
        sourceTs: "1796600900.000100",
      })
    : [];
  check(
    "the source's card is cancelled",
    revoked.length === 1 && revoked[0]?.status === "cancelled",
  );

  /* UNIT_BOUNDARY_DESCRIPTION: retention keeps the deduplication fence for a day
   * and the proposal's text for an hour past its offer. */
  await cleanup();
  const scrubbed = await propose("1796601000.000100", "C0SCRUB", 100);
  check("a card is drawn for the retention case", scrubbed.ok === true);
  const aged = await propose("1796601001.000100", "C0AGED", 100);
  check("a second card is drawn too", aged.ok === true);
  await db.execute(
    sql`update slack_dm_proposals set status = 'applied', expires_at = now() - interval '2 hours' where kind = 'proposal'`,
  );
  await db.execute(
    sql`update slack_dm_proposals set created_at = now() - interval '2 days' where source_ts = '1796601001.000100'`,
  );
  const purged = await proposals.purge(
    new Date(Date.now() - 24 * 60 * 60 * 1000),
    new Date(Date.now() - 60 * 60 * 1000),
  );
  check("a row past its day is deleted", purged.deleted === 1);
  check(
    "and an ended row keeps its fence but loses the name and purpose",
    (await proposals.byId(scrubbed.ok ? scrubbed.row.id : ""))?.change ===
      null,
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
