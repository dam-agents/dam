// TEST_OVERVIEW: `dam session list` marks the Session it runs in and keeps the running ones on --running. The sessions port lists an Agent's sessions over its chat socket, and only when the server refuses that socket's upgrade with 403, as it refuses an Agent's own key, which may read its sessions and not use them, asks the platform's own list instead. Any other failure stays a failure, and a refusal of the platform's list too.
import { describe, expect, it, vi } from "vitest";
import { buildSessionListCommand } from "../modules/chat/commands/session-list.js";
import type { ChatService } from "../modules/chat/services/chat-service.js";
import { createSessionsPort } from "../modules/chat/services/sessions-service.js";
import { captureCommandOutput, commandOutput } from "./command-harness.js";

captureCommandOutput();

const summary = {
  sessionId: "s-1",
  title: "Report",
  type: "regular" as const,
  mode: "chat" as never,
  running: true,
  runStartedAt: "2026-12-02T00:00:00.000Z",
  createdAt: "2026-12-01T00:00:00.000Z",
  lastActivityAt: "2026-12-03T00:00:00.000Z",
};

describe("the sessions port's list", () => {
  // TEST_SCENARIO: the chat socket is refused with 403, so the platform's list answers, read as session views of the Agent
  it("asks the platform's list when the chat socket is refused", async () => {
    const platform = { list: vi.fn(async () => [summary]) };
    const port = createSessionsPort({
      acp: {
        list: async () => {
          throw new Error("Unexpected server response: 403");
        },
      },
      platform,
    });
    const listed = await port.list("agent-1");
    expect(platform.list).toHaveBeenCalledWith("agent-1", 50);
    expect(listed).toEqual({
      ok: true,
      value: [
        {
          sessionId: "s-1",
          agentId: "agent-1",
          type: "regular",
          mode: "chat",
          createdAt: "2026-12-01T00:00:00.000Z",
          title: "Report",
          updatedAt: "2026-12-03T00:00:00.000Z",
          running: true,
          runStartedAt: "2026-12-02T00:00:00.000Z",
        },
      ],
    });
  });

  // TEST_SCENARIO: a socket that fails for any other reason is a failure, and the platform's list is not asked; a refusal of the platform's list is a failure too
  it("keeps any other failure, and a refusal of the platform's list", async () => {
    const platform = { list: vi.fn(async () => [summary]) };
    const down = createSessionsPort({
      acp: {
        list: async () => {
          throw new Error("connect ECONNREFUSED");
        },
      },
      platform,
    });
    expect((await down.list("agent-1")).ok).toBe(false);
    expect(platform.list).not.toHaveBeenCalled();

    const refused = createSessionsPort({
      acp: {
        list: async () => {
          throw new Error("Unexpected server response: 403");
        },
      },
      platform: {
        list: async () => {
          throw new Error("agent not found");
        },
      },
    });
    expect(await refused.list("agent-1")).toEqual({
      ok: false,
      error: { kind: "transport", reason: "agent not found" },
    });
  });
});

describe("dam session list", () => {
  const view = (sessionId: string, running: boolean) => ({
    sessionId,
    agentId: "agent-1",
    type: "regular" as const,
    mode: "chat" as never,
    createdAt: `2026-12-0${sessionId.slice(-1)}T00:00:00.000Z`,
    title: `title ${sessionId}`,
    running,
  });
  const chatService = {
    listSessions: async () => ({
      ok: true,
      value: [view("s-1", false), view("s-2", true)],
    }),
  } as unknown as ChatService;
  const command = (env: NodeJS.ProcessEnv) =>
    buildSessionListCommand({ chatService, env: () => env });

  // TEST_SCENARIO: the Session the command runs in is marked current in JSON and with a star in the table, and --running keeps the sessions with a turn running
  it("marks the calling Session and keeps the running ones", async () => {
    await command({ PLATFORM_SESSION_ID: "s-1" }).parseAsync(
      ["agent-1", "--json"],
      { from: "user" },
    );
    const all = JSON.parse(commandOutput.stdout) as {
      sessionId: string;
      current?: true;
    }[];
    expect(all.map((s) => [s.sessionId, s.current])).toEqual([
      ["s-1", true],
      ["s-2", undefined],
    ]);

    commandOutput.stdout = "";
    await command({ PLATFORM_SESSION_ID: "s-1" }).parseAsync(["agent-1"], {
      from: "user",
    });
    const lines = commandOutput.stdout.split("\n");
    expect(lines.find((l) => l.includes("s-1"))).toMatch(/^\*/);
    expect(lines.find((l) => l.includes("s-2"))).toMatch(/^ /);

    commandOutput.stdout = "";
    await command({}).parseAsync(["agent-1", "--running", "--json"], {
      from: "user",
    });
    expect(
      (JSON.parse(commandOutput.stdout) as { sessionId: string }[]).map(
        (s) => s.sessionId,
      ),
    ).toEqual(["s-2"]);
  });
});
