// TEST_OVERVIEW: one pending tool approval can meet two verdicts at once, from Home and from the chat. The tool runs on exactly one answer: a verdict that loses the row decision must not reach the harness, and the row must record the answer the runtime accepted, not the one that lost. The harness stand-in here accepts the first answer to arrive and drops every later one, as the runtime does.
import { describe, expect, it } from "vitest";
import { recordedOptionsOf, TOOL_CALL_ID_MAX } from "api-server-api";
import type { AcpPermissionOption } from "api-server-api";

import { createApprovalsRelayService } from "../../modules/approvals/services/approvals-relay-service.js";
import { createToolApprovalReports } from "../../modules/approvals/services/tool-approval-reports.js";
import type { RedisBus } from "../../core/redis-bus.js";
import {
  allowMethods,
  makeFakeApprovalsRepo,
  makeTestApprovalsService,
} from "../helpers/approvals-fakes.js";

const AGENT = "agent-1";
const SESSION = "sess-1";
const RPC = "platform-lease-in-07f1-3-11";
const ROW = `acpnative:${AGENT}:${SESSION}:${RPC}`;
const OPTIONS = [
  { optionId: "allow", kind: "allow_once" as const },
  { optionId: "no", kind: "reject_once" as const },
];

function makeRepo() {
  const fake = makeFakeApprovalsRepo();
  const rows = fake.rows;
  const repo = allowMethods(fake.repo, [
    "insertIfAbsent",
    "getPending",
    "listPendingForInstance",
    "resolvePending",
    "correctResolvedVerdict",
    "markDelivered",
    "expirePending",
  ]);
  repo.listPendingForInstance = async () => [];
  repo.markDelivered = async () => {};
  repo.expirePending = async () => false;
  let holdNextCas: Promise<void> | null = null;
  const baseResolvePending = repo.resolvePending;
  repo.resolvePending = async (id, verdict, decidedBy, opts) => {
    if (holdNextCas) {
      const gate = holdNextCas;
      holdNextCas = null;
      await gate;
    }
    return baseResolvePending(id, verdict, decidedBy, opts);
  };
  return {
    rows,
    repo,
    holdNextCas: (gate: Promise<void>) => {
      holdNextCas = gate;
    },
  };
}

function makeHarness() {
  const frames: { optionId?: string }[] = [];
  let accepted: { optionId?: string } | null = null;
  const answer = (optionId?: string) => {
    if (!accepted) accepted = { ...(optionId !== undefined && { optionId }) };
  };
  return {
    frames,
    accepted: () => accepted,
    answer,
    sender: {
      async send(_agentId: string, frame: string) {
        const parsed = JSON.parse(frame) as {
          result: { outcome: { optionId?: string } };
        };
        const optionId = parsed.result.outcome.optionId;
        frames.push({ optionId });
        answer(optionId);
      },
    },
  };
}

function setup() {
  const { rows, repo, holdNextCas } = makeRepo();
  const harness = makeHarness();
  const relay = createApprovalsRelayService({ repo, bus: {} as RedisBus });
  const reports = createToolApprovalReports({ relay, ownerSub: "owner-1" });
  const service = makeTestApprovalsService({
    repo,
    wrapperFrameSender: harness.sender,
  });
  const asked = (options: AcpPermissionOption[] = OPTIONS) =>
    relay.recordAcpNativePending({
      agentId: AGENT,
      sessionId: SESSION,
      rpcId: RPC,
      ownerSub: "owner-1",
      toolName: "Bash rm -rf build",
      toolCallId: "tc-11",
      args: { command: "rm -rf build" },
      options,
    });
  return { rows, harness, reports, service, asked, holdNextCas };
}

describe("tool approval race", () => {
  // TEST_SCENARIO: two clients act on the same pending row, each having loaded it as pending, so both reach the row decision. The denial decides it; the approval loses. A losing approval that is still sent arrives first and the runtime accepts it, so the tool runs under a recorded denial. The loser must not be transmitted.
  it("never transmits a verdict that lost the row decision", async () => {
    const { rows, harness, service, asked, holdNextCas } = setup();
    await asked();

    let releaseApproval: () => void = () => {};
    holdNextCas(
      new Promise<void>((resolve) => {
        releaseApproval = resolve;
      }),
    );

    const approval = service.approveOnce(ROW);
    await Promise.resolve();
    const denial = await service.dismiss(ROW);
    releaseApproval();
    const approvalOutcome = await approval;
    await denial;

    expect(harness.frames.map((f) => f.optionId)).toEqual(["no"]);
    expect(harness.accepted()).toEqual({ optionId: "no" });
    expect(approvalOutcome.outcome).toBe("not_actionable");
    expect(rows[0]).toMatchObject({
      status: "resolved",
      verdict: "deny_once",
    });
  });

  // TEST_SCENARIO: the chat answered before Home did, and the runtime took that answer, while Home's approval decided the row. The record and the tool must not disagree: the runtime accepted a denial, so the row must end denied even though Home recorded an approval.
  it("records the answer the runtime accepted, not the one that lost", async () => {
    const { rows, harness, reports, service, asked } = setup();
    await asked();
    harness.answer("no");

    const outcome = await service.approveOnce(ROW);
    await reports.ended(AGENT, {
      sessionId: SESSION,
      rpcId: RPC,
      outcome: { outcome: "selected", optionId: "no" },
    });

    expect(outcome.outcome).toBe("applied");
    expect(harness.accepted()).toEqual({ optionId: "no" });
    expect(rows[0]).toMatchObject({
      status: "resolved",
      verdict: "deny_once",
    });
  });

  // TEST_SCENARIO: the row keeps a bounded catalog, so a request can hold a reject option the row did not keep, and the owner's Dismiss reaches the harness through whatever option the row still holds. A denial must choose a reject option or cancel: answering with an allow would run the tool the owner refused.
  it("never answers a denial with an allow option", async () => {
    const catalogs = [
      Array.from({ length: 16 }, (_, n) => ({
        optionId: `allow-${n}`,
        kind: "allow_once" as const,
      })),
      [
        { optionId: "allow", kind: "allow_once" as const },
        { optionId: "maybe" },
      ],
      [{ optionId: "allow" }],
      [],
    ];

    for (const options of catalogs) {
      const { harness, service, asked } = setup();
      await asked(options);

      const outcome = await service.dismiss(ROW);

      expect(outcome.outcome).toBe("applied");
      expect(harness.frames).toEqual([{ optionId: undefined }]);
      expect(harness.accepted()).toEqual({});
    }
  });

  // TEST_SCENARIO: a harness can offer two ids that differ only after the recording bound, and a catalog that shortened them would hold a reject whose id is the allow's. Home must compare full ids: with the reject unrecordable, the denial cancels instead of answering with that allow.
  it("never answers a denial with an allow whose id an unrecordable reject shares", async () => {
    const { harness, service, asked } = setup();
    const shared = "x".repeat(TOOL_CALL_ID_MAX);
    await asked(
      recordedOptionsOf([
        { optionId: shared, kind: "allow_once" },
        { optionId: `${shared}-reject`, kind: "reject_once" },
      ]),
    );

    const outcome = await service.dismiss(ROW);

    expect(outcome.outcome).toBe("applied");
    expect(harness.frames).toEqual([{ optionId: undefined }]);
    expect(harness.accepted()).toEqual({});
  });
});
