// TEST_OVERVIEW: While an agent cannot answer for its sessions, the sidebar shows the attention record's last capture of them, as session rows: the last genuine activity orders them, whether a turn ran shows as working, and the harness shows as it does once the agent answers.
import { SessionMode, SessionType } from "api-server-api";
import { expect, it, vi } from "vitest";

vi.mock("../../query-client.js", () => ({ queryClient: {} }));
vi.mock("../../store.js", () => ({ useStore: { getState: () => ({}) } }));
vi.mock("../../trpc.js", () => ({ trpc: {} }));
vi.mock("../../api.js", () => ({ api: {} }));
vi.mock("../../modules/agents/agent-trpc.js", () => ({ agentTrpc: vi.fn() }));

const { provisionalSessionView } =
  await import("../../modules/sessions/api/queries.js");

it("maps a captured session to a session row", () => {
  expect(
    provisionalSessionView(
      {
        agentId: "agent-a",
        sessionId: "s1",
        mode: SessionMode.Chat,
        type: SessionType.ScheduleCron,
        title: "Nightly report",
        scheduleId: "sch-1",
        threadTs: null,
        harness: "codex",
        createdAt: "2026-10-01T10:00:00.000Z",
        activityAt: "2026-10-02T10:00:00.000Z",
        seenAt: "2026-10-02T09:00:00.000Z",
        working: false,
        failed: false,
        promptedAt: null,
      },
      "owner-1",
    ),
  ).toEqual({
    sessionId: "s1",
    agentId: "agent-a",
    type: SessionType.ScheduleCron,
    mode: SessionMode.Chat,
    createdAt: "2026-10-01T10:00:00.000Z",
    scheduleId: "sch-1",
    title: "Nightly report",
    threadTs: null,
    harness: "codex",
    updatedAt: "2026-10-02T10:00:00.000Z",
    running: false,
    seenAt: "2026-10-02T09:00:00.000Z",
  });
});

it("keeps the thread key so the row can name its Slack channel", () => {
  const row = provisionalSessionView(
    {
      agentId: "agent-a",
      sessionId: "s2",
      mode: SessionMode.Chat,
      type: SessionType.ChannelSlack,
      title: "Deploy question",
      scheduleId: null,
      threadTs: "C123:1760000000.000100",
      harness: null,
      createdAt: "2026-10-01T10:00:00.000Z",
      activityAt: null,
      seenAt: null,
      working: false,
      failed: false,
      promptedAt: null,
    },
    "owner-1",
  );
  expect(row.threadTs).toBe("C123:1760000000.000100");
});
