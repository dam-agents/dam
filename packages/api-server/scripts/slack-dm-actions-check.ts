/**
 * TEST_OVERVIEW: a DM change proposal's row on a real database. The unit suite
 * models the store; what only a real server can show is that one source message
 * mints one capability, ever, that an edit is refused and a redelivery after
 * consumption cannot reissue it, that the rate window counts reservations and
 * serialises distinct sources of one DM, that the first click records its answer
 * and no later click takes a claim over, that the claim token fences an old
 * executor, that a claim whose lease ran out ends as a report-only failure, that
 * the one committing transaction binds the Agent the change creates and marks
 * the outcome applied together, only while the row is claimed by that token and
 * the identity link and the assistant's DM binding still hold, that an expiry is
 * the database's wall clock taken after the lock, and that retention touches only
 * terminal rows.
 *
 * Run by `mise run //packages/api-server:test:slack-dm-actions` against a
 * disposable database with this branch's migrations applied.
 */
import { createDb, sql } from "db";
import { createSlackDmProposalsRepository } from "../src/modules/channels/infrastructure/slack-dm-proposals-repository.js";
import {
  verifySlackDmCommit,
  writeSlackDmCommit,
  type SlackDmCommitRef,
} from "../src/modules/channels/infrastructure/slack-dm-commit.js";
import { identityLinkGeneration } from "../src/modules/channels/infrastructure/identity-links-repository.js";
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
const OTHER_OWNER = "sub-dm-actions-check-other";
const AGENT = "agent-dm-actions-check";
const DESTINATION = "agent-dm-actions-check-new";
const TEAM = "T0DMACTIONS";
const IM = "D0DMACTIONS";
const USER = "U0DMACTIONS";
const OTHER_USER = "U0DMACTIONSOTHER";
const CHANNEL = "C0DMACTIONS";

const proposals = createSlackDmProposalsRepository(db);

async function cleanup(): Promise<void> {
  await db.execute(
    sql`delete from slack_dm_proposals where owner_sub in (${OWNER}, ${OTHER_OWNER}) or agent_id in (${AGENT}, ${DESTINATION})`,
  );
  await db.execute(
    sql`delete from channels where agent_id in (${AGENT}, ${DESTINATION})`,
  );
  await db.execute(
    sql`delete from identity_links where external_user_id = ${USER}`,
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the two rows the committing transaction proves
 * against, written as the production writers write them: this person's Slack
 * link, and the assistant's live binding to the DM the card was answered in. The
 * Agent the change creates is a different id, which has no binding until the
 * transaction writes one. */
async function seed(): Promise<SlackDmCommitRef> {
  await db.execute(
    sql`insert into identity_links (provider, external_user_id, keycloak_sub, team_id) values ('slack', ${USER}, ${OWNER}, ${TEAM})`,
  );
  await db.execute(
    sql`insert into channels (agent_id, owner, type, config) values (${AGENT}, ${OWNER}, 'slack', ${JSON.stringify({ slackChannelId: IM, teamId: TEAM })}::jsonb)`,
  );
  const link = (
    await db.execute<{
      keycloakSub: string;
      teamId: string;
      createdAt: string;
    }>(
      sql`select keycloak_sub as "keycloakSub", team_id as "teamId", created_at as "createdAt" from identity_links where provider = 'slack' and external_user_id = ${USER}`,
    )
  )[0]!;
  const binding = (
    await db.execute<{ createdAt: string }>(
      sql`select created_at as "createdAt" from channels where agent_id = ${AGENT} and type = 'slack'`,
    )
  )[0]!;
  return {
    ownerSub: OWNER,
    assistantAgentId: AGENT,
    destinationAgentId: DESTINATION,
    teamId: TEAM,
    channelId: CHANNEL,
    imId: IM,
    slackUserId: USER,
    bindingCreatedAt: new Date(binding.createdAt).toISOString(),
    linkGeneration: identityLinkGeneration({
      ...link,
      createdAt: new Date(link.createdAt),
    }),
  };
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
      profileId: "profile-1",
      harness: "claude-code",
      model: "sonnet-5",
      settings: null,
      providerConnectionId: "conn-provider",
      connectionIds: ["conn-provider"],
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
    bindingCreatedAt: "2026-01-02T00:00:00.000Z",
    linkGeneration: "generation-check",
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
    windowMs: 10 * 60 * 1000,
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

  check(
    "the capability is drawn into a proposal",
    (await propose("1796600100.000100")).ok === true,
  );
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
          windowMs: 60_000,
          cardsPerWindow: 100,
        })
      ).ok === false,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: the window counts reservations, so a refused
   * attempt adds no row and leaves its capability open to be used again. */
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
    "a fresh claim fences a previous executor out of finishing",
    (await proposals.finishClaimed({
      id: row!.id,
      token: "not-the-token",
      status: "failed",
      error: "revoked",
    })) === false,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: the committing transaction binds the Agent the
   * change creates — not the assistant whose DM it was — and marks the row
   * applied in that same transaction, only while the identities the card was
   * drawn under still hold. It is the production adapter's own verify and write. */
  const ref = { ...(await seed()), channelId: "C0CLICK" };
  const moved = await proposals.commitApplied({
    id: row!.id,
    token: firstClick!.claimToken!,
    verify: async (tx) =>
      verifySlackDmCommit(tx, { ...ref, linkGeneration: "a-stale-generation" }),
    write: async () => {
      throw new Error("a moved generation must not write");
    },
  });
  check(
    "a link generation that moved aborts the commit",
    moved.ok === false && moved.reason === "moved",
  );
  const assistantOnly = await proposals.commitApplied({
    id: row!.id,
    token: firstClick!.claimToken!,
    verify: async (tx) =>
      verifySlackDmCommit(tx, { ...ref, assistantAgentId: DESTINATION }),
    write: async () => {
      throw new Error("a source binding that moved must not write");
    },
  });
  check(
    "a source binding that does not match aborts the commit",
    assistantOnly.ok === false && assistantOnly.reason === "moved",
  );
  const stale = await proposals.commitApplied({
    id: row!.id,
    token: "another-token",
    verify: async (tx) => verifySlackDmCommit(tx, ref),
    write: async (tx) => writeSlackDmCommit(tx, ref),
  });
  check(
    "a token that is not the row's aborts it",
    stale.ok === false && stale.reason === "not-claimed",
  );
  const committed = await proposals.commitApplied({
    id: row!.id,
    token: firstClick!.claimToken!,
    verify: async (tx) => verifySlackDmCommit(tx, ref),
    write: async (tx) => writeSlackDmCommit(tx, ref),
  });
  check("the claim's own token commits it", committed.ok === true);
  const settled = (
    await db.execute<{ status: string; bound: number; assistant: number }>(
      sql`select (select status from slack_dm_proposals where id = ${row!.id}) as status,
                 (select count(*)::int from channels where agent_id = ${DESTINATION} and type = 'slack' and config->>'slackChannelId' = ${ref.channelId}) as bound,
                 (select count(*)::int from channels where agent_id = ${AGENT} and type = 'slack') as assistant`,
    )
  )[0]!;
  check(
    "the destination Agent is bound and the row applied together",
    settled.status === "applied" && settled.bound === 1,
  );
  check(
    "and the assistant keeps only its own DM binding",
    settled.assistant === 1,
  );
  check(
    "an applied row is never claimed again",
    (await claim("confirm")) === null,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: a link removed and made again, or reassigned to
   * another account, is a different generation, so a card drawn under the old one
   * cannot commit; nothing is written and the row stays claimed. */
  await db.execute(
    sql`update identity_links set keycloak_sub = ${OTHER_OWNER} where provider = 'slack' and external_user_id = ${USER}`,
  );
  const reassigned = await propose("1796600650.000100", "C0MOVED", 100);
  const reassignedRow = reassigned.ok ? reassigned.row : null;
  await proposals.setCardTsIfOpen(reassignedRow!.id, "1796600651.000200");
  const reassignedClick = await proposals.claim({
    handle: "handle-" + reassignedRow!.id,
    answer: "confirm",
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    cardTs: "1796600651.000200",
  });
  const refused = await proposals.commitApplied({
    id: reassignedRow!.id,
    token: reassignedClick!.claimToken!,
    verify: async (tx) => verifySlackDmCommit(tx, ref),
    write: async (tx) => writeSlackDmCommit(tx, ref),
  });
  check(
    "a reassigned link aborts the commit",
    refused.ok === false && refused.reason === "moved",
  );
  check(
    "and nothing was bound",
    (
      await db.execute<{ n: number }>(
        sql`select count(*)::int as n from channels where agent_id = ${DESTINATION} and config->>'slackChannelId' = 'C0MOVED'`,
      )
    )[0]!.n === 0,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: a claim is never taken over. Once its lease has run
   * out only the retention pass ends it, as a terminal report-only outcome whose
   * token is voided, so no later click and no old executor runs the work again. */
  await cleanup();
  await seed();
  const stranded = await propose("1796600700.000100", "C0STRANDED", 100);
  const strandedRow = stranded.ok ? stranded.row : null;
  await proposals.setCardTsIfOpen(strandedRow!.id, "1796600701.000200");
  const strandedClaim = await proposals.claim({
    handle: "handle-" + strandedRow!.id,
    answer: "confirm",
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    cardTs: "1796600701.000200",
  });
  check(
    "the same answer never takes a live claim over",
    (await proposals.claim({
      handle: "handle-" + strandedRow!.id,
      answer: "confirm",
      teamId: TEAM,
      imId: IM,
      slackUserId: USER,
      cardTs: "1796600701.000200",
    })) === null,
  );
  await db.execute(
    sql`update slack_dm_proposals set claimed_at = clock_timestamp() - interval '11 minutes' where id = ${strandedRow!.id}`,
  );
  const ended = await proposals.strandClaims();
  check(
    "a claim past its lease ends as a report-only failure",
    ended.some((row) => row.id === strandedRow!.id),
  );
  check(
    "with its token voided and its outcome recorded",
    (await proposals.byId(strandedRow!.id))?.status === "failed" &&
      (await proposals.byId(strandedRow!.id))?.claimToken === null &&
      (await proposals.byId(strandedRow!.id))?.error === "check",
  );
  check(
    "and the old executor cannot finish it afterwards",
    (await proposals.finishClaimed({
      id: strandedRow!.id,
      token: strandedClaim!.claimToken!,
      status: "applied",
    })) === false,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: an expiry is the database's wall clock, taken
   * after the lock: a card that expires while its claim waits on the lock is
   * still refused. */
  await cleanup();
  const expiring = await propose("1796600800.000100", "C0EXPIRED", 100);
  const expiringRow = expiring.ok ? expiring.row : null;
  await proposals.setCardTsIfOpen(expiringRow!.id, "1796600801.000200");
  await db.execute(
    sql`update slack_dm_proposals set expires_at = clock_timestamp() + interval '1 second' where id = ${expiringRow!.id}`,
  );
  await db.execute(
    sql`update slack_dm_proposals set expires_at = clock_timestamp() - interval '1 second' where id = ${expiringRow!.id}`,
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
    })) === null,
  );
  check(
    "and the sweep ends it",
    (await proposals.expireStale()) >= 1 &&
      (await proposals.byId(expiringRow!.id))?.status === "expired",
  );

  /* UNIT_BOUNDARY_DESCRIPTION: an edit or a delete of the source takes back what
   * it asked for while no click has claimed it. */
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
    "the source's open card is cancelled",
    revoked.length === 1 && revoked[0]?.status === "cancelled",
  );

  /* UNIT_BOUNDARY_DESCRIPTION: a claimed row is not taken back by an edit, since
   * an effect may already exist; only the click that holds it moves it. */
  const claimed = await propose("1796600901.000100", "C0CLAIMED");
  const claimedRow = claimed.ok ? claimed.row : null;
  await proposals.setCardTsIfOpen(claimedRow!.id, "1796600902.000200");
  await proposals.claim({
    handle: "handle-" + claimedRow!.id,
    answer: "confirm",
    teamId: TEAM,
    imId: IM,
    slackUserId: USER,
    cardTs: "1796600902.000200",
  });
  const claimedRevoke = await proposals.revokeSource({
    agentId: AGENT,
    imId: IM,
    sourceTs: "1796600901.000100",
  });
  check(
    "a claimed row survives an edit of its source",
    claimedRevoke.length === 0 &&
      (await proposals.byId(claimedRow!.id))?.status === "claimed",
  );

  /* UNIT_BOUNDARY_DESCRIPTION: retention keeps the deduplication fence for a day
   * and the proposal's text for an hour past its offer, and it never touches a
   * row that is open or claimed. */
  await cleanup();
  const scrubbed = await propose("1796601000.000100", "C0SCRUB", 100);
  const open = await propose("1796601001.000100", "C0OPEN", 100);
  const claimedKeep = await propose("1796601002.000100", "C0KEEP", 100);
  check(
    "three cards are drawn for the retention case",
    scrubbed.ok && open.ok && claimedKeep.ok,
  );
  await proposals.finishClaimed({
    id: scrubbed.ok ? scrubbed.row.id : "",
    token:
      (await proposals.byId(scrubbed.ok ? scrubbed.row.id : ""))!.claimToken ??
      "none",
    status: "cancelled",
  });
  await db.execute(
    sql`update slack_dm_proposals set status = 'cancelled', updated_at = clock_timestamp() - interval '2 hours', expires_at = clock_timestamp() - interval '2 hours' where id = ${scrubbed.ok ? scrubbed.row.id : ""}`,
  );
  await db.execute(
    sql`update slack_dm_proposals set status = 'failed', updated_at = clock_timestamp() - interval '2 hours', created_at = clock_timestamp() - interval '2 days' where id = ${open.ok ? open.row.id : ""}`,
  );
  const purged = await proposals.purge(
    new Date(Date.now() - 24 * 60 * 60 * 1000),
    new Date(Date.now() - 60 * 60 * 1000),
  );
  check("a terminal row past its day is deleted", purged.deleted === 1);
  check(
    "and another keeps its fence but loses the name and purpose",
    (await proposals.byId(scrubbed.ok ? scrubbed.row.id : ""))?.change === null,
  );
  check(
    "a row that is still waiting keeps everything",
    (await proposals.byId(claimedKeep.ok ? claimedKeep.row.id : ""))?.change !==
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
