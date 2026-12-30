// TEST_OVERVIEW: `dam artifact share` lets a person, or their own agent, manage who can open an artifact from a terminal. `--public` opens the link to anyone, and `--expires-in-hours` sets the deletion date, 0 removing it. Without flags it only reads the artifact and prints its level, link and viewers. `--add` adds viewers and makes the artifact restricted, `--remove` takes viewers off and keeps the level, and `--private` closes the link; each change is one sharing write that names only the emails to add or remove, so the server keeps the rest of the list. An email the server would refuse, or `--private` with `--add`, fails before any call.
import { TRPCClientError } from "@trpc/client";
import { describe, expect, it, vi } from "vitest";
import type { ArtifactAgentViewer, LibraryArtifact } from "api-server-api";
import { buildShareCommand } from "../modules/artifact/commands/share.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../modules/shared/exit-codes.js";
import {
  captureCommandOutput,
  commandOutput,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const run = (
  handlers: {
    get?: (input: unknown) => Promise<LibraryArtifact>;
    setSharing?: (input: unknown) => Promise<LibraryArtifact>;
    agents?: ArtifactAgentViewer[];
  },
  args: string[],
  code = EXIT_SUCCESS,
) =>
  runCommand(
    buildShareCommand({
      ...okPreflightDeps(),
      buildTrpc: () =>
        ({
          artifactLibrary: {
            get: { query: handlers.get },
            setSharing: { mutate: handlers.setSharing },
            agentViewers: { query: async () => handlers.agents ?? [] },
          },
        }) as unknown as TrpcClient,
    }),
    args,
    code,
  );

function artifact(overrides: Partial<LibraryArtifact>): LibraryArtifact {
  return {
    id: "art-1",
    title: "Quarterly report",
    icon: null,
    description: null,
    slug: "slug-1",
    kind: "markdown",
    contentType: "text/markdown",
    fileName: "report.md",
    sizeBytes: 6,
    version: 1,
    folderId: null,
    sourcePath: null,
    agentId: "agent-1",
    visibility: "restricted",
    interactive: false,
    expiresAt: null,
    viewCount: 0,
    shareUrl: "https://share.example.com/a/slug-1",
    viewers: ["ada@example.com", "bob@example.com"],
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("dam artifact share", () => {
  // TEST_SCENARIO: the user asks who can see an artifact; with no flags the command reads it and changes nothing.
  it("shows the level, the link and the viewers without changing anything", async () => {
    const get = vi.fn(async () => artifact({}));
    const setSharing = vi.fn();
    const out = await run({ get, setSharing }, ["art-1"]);
    expect(get).toHaveBeenCalledWith({ id: "art-1" });
    expect(setSharing).not.toHaveBeenCalled();
    expect(out).toBe(
      "Quarterly report is restricted: only you and its viewers can open https://share.example.com/a/slug-1.\n" +
        "Viewers:\n  ada@example.com\n  bob@example.com\n",
    );
  });

  // TEST_SCENARIO: sharing with colleagues sends only the normalised emails to add, with restricted, so the server keeps everyone already on the list.
  it("adds viewers and makes the artifact restricted", async () => {
    const setSharing = vi.fn(async () => artifact({}));
    await run({ setSharing }, [
      "art-1",
      "--add",
      " Ada@Example.com ",
      "--add",
      "bob@example.com",
    ]);
    expect(setSharing).toHaveBeenCalledWith({
      id: "art-1",
      visibility: "restricted",
      addViewers: ["ada@example.com", "bob@example.com"],
    });
  });

  // TEST_SCENARIO: a person shares the artifact with two agents by id, one of them to edit, and takes a third off; the output names each agent and what it may do.
  it("shares with agents by id, to view or to edit", async () => {
    const setSharing = vi.fn(async () => artifact({}));
    const agents: ArtifactAgentViewer[] = [
      {
        agentId: "agent-1",
        canEdit: true,
        name: "analyst",
        ownerName: "Ben",
        actsAsOwner: false,
        lastReadAt: null,
      },
    ];
    const out = await run({ setSharing, agents }, [
      "art-1",
      "--add-agent",
      "agent-2",
      "--add-agent-editor",
      "agent-1",
      "--remove-agent",
      "agent-3",
    ]);
    expect(setSharing).toHaveBeenCalledWith({
      id: "art-1",
      visibility: "restricted",
      addAgents: [
        { agentId: "agent-2", canEdit: false },
        { agentId: "agent-1", canEdit: true },
      ],
      removeAgents: ["agent-3"],
    });
    expect(out).toContain("agent-1  analyst (Ben): can edit");
  });

  // TEST_SCENARIO: removing a person keeps the artifact at its level, and --private closes the link; the JSON output carries the viewers.
  it("removes viewers at the same level, and makes the artifact private", async () => {
    const setSharing = vi.fn(async () =>
      artifact({ viewers: ["ada@example.com"] }),
    );
    const out = await run({ setSharing }, [
      "art-1",
      "--remove",
      "bob@example.com",
      "--json",
    ]);
    expect(setSharing).toHaveBeenLastCalledWith({
      id: "art-1",
      removeViewers: ["bob@example.com"],
    });
    expect(JSON.parse(out)).toMatchObject({
      visibility: "restricted",
      viewers: ["ada@example.com"],
    });
    await run({ setSharing }, ["art-1", "--private"]);
    expect(setSharing).toHaveBeenLastCalledWith({
      id: "art-1",
      visibility: "private",
    });
  });

  // TEST_SCENARIO: the user asks for a link anyone can open, or for the artifact to be deleted on a date; --public opens it, and 0 hours removes the date.
  it("makes the artifact public, and sets or clears its deletion date", async () => {
    const setSharing = vi.fn(async () => artifact({ visibility: "public" }));
    await run({ setSharing }, ["art-1", "--public"]);
    expect(setSharing).toHaveBeenLastCalledWith({
      id: "art-1",
      visibility: "public",
    });
    await run({ setSharing }, ["art-1", "--expires-in-hours", "48"]);
    expect(setSharing).toHaveBeenLastCalledWith({
      id: "art-1",
      expiresInHours: 48,
    });
    await run({ setSharing }, ["art-1", "--expires-in-hours", "0"]);
    expect(setSharing).toHaveBeenLastCalledWith({
      id: "art-1",
      expiresInHours: null,
    });
    await run(
      { setSharing },
      ["art-1", "--public", "--add", "ada@example.com"],
      EXIT_INVALID_INPUT,
    );
    expect(setSharing).toHaveBeenCalledTimes(3);
  });

  // TEST_SCENARIO: input the server would refuse fails before any call, with the flag named.
  it("refuses a bad email, and --private with --add, before calling the server", async () => {
    const setSharing = vi.fn();
    await run({ setSharing }, ["art-1", "--add", "ada"], EXIT_INVALID_INPUT);
    expect(commandOutput.stderr).toContain(
      '--add takes an email address, not "ada"',
    );
    await run(
      { setSharing },
      ["art-1", "--private", "--add", "ada@example.com"],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain(
      "--private cannot be used with --add",
    );
    expect(setSharing).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the server refuses to add viewers to an interactive page; the command prints the server's reason and exits non-zero.
  it("prints the server's refusal", async () => {
    const setSharing = vi.fn(async (): Promise<LibraryArtifact> => {
      throw TRPCClientError.from({
        error: {
          code: -32003,
          message:
            "Only the owner shares it with named people, in the app's Share dialog.",
          data: { code: "FORBIDDEN" },
        },
      } as never);
    });
    await run(
      { setSharing },
      ["art-1", "--add", "ada@example.com"],
      EXIT_RUNTIME_FAILURE,
    );
    expect(commandOutput.stderr).toContain("in the app's Share dialog");
  });
});
