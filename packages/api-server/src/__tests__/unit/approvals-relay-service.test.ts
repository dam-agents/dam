import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Subscription } from "rxjs";
import { acpNativeRowId } from "api-server-api";

import { createApprovalsRelayService } from "../../modules/approvals/services/approvals-relay-service.js";
import type { RedisBus } from "../../core/redis-bus.js";
import { EventType, events$, type DomainEvent } from "../../events.js";
import {
  allowMethods,
  makeFakeApprovalsRepo,
} from "../helpers/approvals-fakes.js";

// TEST_OVERVIEW: the relay mirrors in-session ACP permission prompts into pending_approvals. A prompt re-sent under a new rpc id (a reload re-attaches the session) must not leave the earlier row pending, and an in-session answer must record the verdict of the option the user chose.

const AGENT = "agent-1";
const SESSION = "sess-1";
const OPTIONS = [
  { optionId: "allow", kind: "allow_once" as const },
  { optionId: "allow-all", kind: "allow_always" as const },
  { optionId: "no", kind: "reject_once" as const },
  { optionId: "never", kind: "reject_always" as const },
];

function makeRepo() {
  const fake = makeFakeApprovalsRepo();
  const repo = allowMethods(fake.repo, [
    "insertPending",
    "insertIfAbsent",
    "getPending",
    "listPendingForInstance",
    "resolvePending",
    "expirePending",
  ]);
  repo.listPendingForInstance = async (agentId, opts) =>
    fake.rows.filter(
      (r) =>
        r.agentId === agentId && (!opts?.status || r.status === opts.status),
    );
  return { rows: fake.rows, repo };
}

function setup() {
  const { rows, repo } = makeRepo();
  const service = createApprovalsRelayService({
    repo,
    bus: {} as RedisBus,
  });
  const record = (rpcId: string, toolCallId: string) =>
    service.recordAcpNativePending({
      agentId: AGENT,
      sessionId: SESSION,
      rpcId,
      ownerSub: "owner-1",
      toolName: "Write /tmp/a",
      toolCallId,
      args: { path: "/tmp/a" },
      options: OPTIONS,
    });
  return { rows, service, record };
}

let events: DomainEvent[] = [];
let sub: Subscription;
beforeEach(() => {
  events = [];
  sub = events$().subscribe((e) => events.push(e));
});
afterEach(() => sub.unsubscribe());

describe("recordAcpNativePending", () => {
  // TEST_SCENARIO: QA repro — a reload re-sends the open prompt as platform-lease-in-4; the row mirrored for platform-lease-in-3 must stop counting as waiting.
  it("expires the row of the same tool call mirrored under an earlier rpc id", async () => {
    const { rows, record } = setup();
    await record("platform-lease-in-3", "tc-1");
    await record("platform-lease-in-4", "tc-1");

    const stale = acpNativeRowId(AGENT, SESSION, "platform-lease-in-3");
    expect(rows.find((r) => r.id === stale)?.status).toBe("expired");
    expect(
      rows.find(
        (r) => r.id === acpNativeRowId(AGENT, SESSION, "platform-lease-in-4"),
      )?.status,
    ).toBe("pending");
    expect(
      events.some(
        (e) => e.type === EventType.ApprovalResolved && e.approvalId === stale,
      ),
    ).toBe(true);
  });

  // TEST_SCENARIO: a failed supersede scan must not lose the new row — the relay drops its tracking when the record call rejects, and the in-session answer would then never resolve it.
  it("still returns the new row id when the supersede scan fails", async () => {
    const { rows, repo } = makeRepo();
    repo.listPendingForInstance = async () => {
      throw new Error("db down");
    };
    const service = createApprovalsRelayService({ repo, bus: {} as RedisBus });
    const rowId = await service.recordAcpNativePending({
      agentId: AGENT,
      sessionId: SESSION,
      rpcId: "5",
      ownerSub: "owner-1",
      toolName: "Write /tmp/a",
      toolCallId: "tc-1",
      args: {},
      options: OPTIONS,
    });
    expect(rowId).toBe(rows[0]?.id);
  });

  // TEST_SCENARIO: two distinct tool calls waiting in one session are both real prompts.
  it("keeps the rows of other tool calls pending", async () => {
    const { rows, record } = setup();
    await record("1", "tc-1");
    await record("2", "tc-2");
    expect(rows.map((r) => r.status)).toEqual(["pending", "pending"]);
  });
});

describe("resolveAcpNativeFromInSession", () => {
  // TEST_SCENARIO: each chosen option records its own verdict, and a cancelled prompt records a denial, not an allow.
  it.each([
    [{ outcome: "selected", optionId: "allow" }, "allow_once"],
    [{ outcome: "selected", optionId: "allow-all" }, "allow"],
    [{ outcome: "selected", optionId: "no" }, "deny_once"],
    [{ outcome: "selected", optionId: "never" }, "deny"],
    [{ outcome: "cancelled" }, "deny_once"],
  ])("records %o as %s", async (outcome, verdict) => {
    const { rows, service, record } = setup();
    const rowId = await record("7", "tc-1");
    await service.resolveAcpNativeFromInSession(rowId!, outcome);
    expect(rows[0]).toMatchObject({ status: "resolved", verdict });
  });
});
