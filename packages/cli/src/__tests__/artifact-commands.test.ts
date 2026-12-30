// TEST_OVERVIEW: the `dam artifact` commands an agent publishes and reads its artifacts with, in place of the platform's artifact tools. A file goes inline when it is UTF-8 text that fits one call, and otherwise through a short-lived upload link whose size limit holds before any byte moves. A publish names the agent the CLI runs in and, for a new version, the Session it runs in, and its JSON carries the in-app link. Page data is read from files, and a download saves the bytes the link serves.
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryArtifact, SharedArtifact } from "api-server-api";
import { buildCreateCommand } from "../modules/artifact/commands/create.js";
import { buildDataCommands } from "../modules/artifact/commands/data.js";
import { buildDownloadCommand } from "../modules/artifact/commands/download.js";
import { buildGetCommand } from "../modules/artifact/commands/get.js";
import { buildListCommand } from "../modules/artifact/commands/list.js";
import { buildUpdateCommand } from "../modules/artifact/commands/update.js";
import { SESSION_ID_VARIABLES } from "../modules/shared/calling-session.js";
import type { ArtifactCommandDeps } from "../modules/artifact/commands/shared.js";
import type { ArtifactTransfer } from "../modules/artifact/infrastructure/transfer.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import { EXIT_INVALID_INPUT } from "../modules/shared/exit-codes.js";
import {
  captureCommandOutput,
  commandOutput,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const AGENT = "agent-0a1b";
const SESSION = "s-calling";

function artifact(overrides: Partial<LibraryArtifact> = {}): LibraryArtifact {
  return {
    id: "art-1",
    title: "Weekly report",
    icon: "📈",
    description: null,
    slug: "slug-1",
    kind: "markdown",
    contentType: "text/markdown",
    fileName: "report.md",
    sizeBytes: 6,
    version: 1,
    folderId: null,
    sourcePath: null,
    agentId: AGENT,
    visibility: "private",
    interactive: false,
    expiresAt: null,
    viewCount: 0,
    shareUrl: null,
    viewers: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function sharedArtifact(
  overrides: Partial<SharedArtifact> = {},
): SharedArtifact {
  return {
    id: "art-9",
    sharedWithYou: true,
    title: "Launch numbers",
    description: "Signups of the launch",
    icon: null,
    kind: "markdown",
    contentType: "text/markdown",
    fileName: "numbers.md",
    sizeBytes: 6,
    version: 4,
    fromVersion: 2,
    interactive: false,
    canEdit: true,
    agentName: "analyst",
    ownerName: "Ben",
    opensInApp: false,
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function world() {
  const library = {
    create: vi.fn(async (_input: object) => artifact()),
    update: vi.fn(async (_input: object) => artifact({ version: 2 })),
    uploadUrl: vi.fn(async (_input: { fileName: string }) => ({
      url: "https://objects.example/put",
      uploadRef: "library/owner/staging/u1/arch.png",
      contentType: "image/png",
      expiresSeconds: 900,
      maxBytes: 64,
    })),
    downloadUrl: vi.fn(async (_input: object) => ({
      url: "https://objects.example/get",
      fileName: "report.md",
      contentType: "text/markdown",
      sizeBytes: 5,
      version: 3,
      expiresSeconds: 900,
    })),
    writePageData: vi.fn(async (_input: object) => []),
    list: vi.fn(async (_input: object) => [artifact()]),
    get: vi.fn(async (_input: object) => artifact()),
    getContent: vi.fn(async (_input: object) => ({
      kind: "markdown",
      contentType: "text/markdown",
      fileName: "report.md",
      content: "# hi",
      binary: false,
      tooLarge: false,
    })),
  };
  const sharing = {
    get: vi.fn(async (_input: object): Promise<SharedArtifact | null> => null),
    sharedWith: vi.fn(async (_input: object): Promise<SharedArtifact[]> => []),
    publish: vi.fn(async (_input: object) => sharedArtifact({ version: 5 })),
  };
  const transfer = {
    put: vi.fn(async (_url: string, _file: Blob, _type: string) => {}),
    get: vi.fn(async () => Readable.from([Buffer.from("bytes")])),
  } satisfies ArtifactTransfer;
  const deps: ArtifactCommandDeps = {
    ...okPreflightDeps(),
    createAgentService: () => {
      throw new Error("no agent is resolved by name here");
    },
    transfer,
    buildTrpc: () =>
      ({
        artifactLibrary: {
          create: { mutate: library.create },
          update: { mutate: library.update },
          uploadUrl: { mutate: library.uploadUrl },
          downloadUrl: { query: library.downloadUrl },
          writePageData: { mutate: library.writePageData },
          list: { query: library.list },
          get: { query: library.get },
          getContent: { query: library.getContent },
        },
        sharedArtifacts: {
          get: { query: sharing.get },
          sharedWith: { query: sharing.sharedWith },
          publish: { mutate: sharing.publish },
        },
      }) as unknown as TrpcClient,
  };
  return { deps, library, sharing, transfer };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "artifact-commands-"));
  vi.stubEnv("PLATFORM_AGENT_ID", AGENT);
  vi.stubEnv("PLATFORM_SESSION_ENV_VARS", "");
  for (const variable of SESSION_ID_VARIABLES) vi.stubEnv(variable, "");
  vi.stubEnv("PLATFORM_SESSION_ID", SESSION);
});
afterEach(() => vi.unstubAllEnvs());

async function file(name: string, content: string | Uint8Array) {
  const path = join(dir, name);
  await writeFile(path, content);
  return path;
}

describe("dam artifact create", () => {
  // TEST_SCENARIO: an agent publishes a Markdown report: the text goes inline under the file's own name, the agent and the Session it runs in are named, and the JSON carries the in-app link.
  it("publishes a text file inline as the agent it runs in", async () => {
    const { deps, library, transfer } = world();
    const path = await file("report.md", "# hi\n");
    const out = await runCommand(buildCreateCommand(deps), [
      path,
      "--title",
      "Weekly report",
      "--icon",
      "📈",
      "--json",
    ]);
    expect(library.create).toHaveBeenCalledWith({
      title: "Weekly report",
      content: "# hi\n",
      fileName: "report.md",
      icon: "📈",
      agentId: AGENT,
      sessionId: SESSION,
    });
    expect(transfer.put).not.toHaveBeenCalled();
    expect(JSON.parse(out)).toMatchObject({
      id: "art-1",
      internal_link: "platform://artifacts/art-1",
    });
    expect(commandOutput.stderr).not.toContain("no Session id");
  });

  // TEST_SCENARIO: --session names the Session over the calling one; with no id anywhere the artifact is still published, names no Session, and stderr says so.
  it("names the Session --session gives, and publishes without one when none is found", async () => {
    const { deps, library } = world();
    const path = await file("report.md", "# hi\n");
    await runCommand(buildCreateCommand(deps), [
      path,
      "--title",
      "R",
      "--session",
      "s-named",
    ]);
    expect(library.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: "s-named" }),
    );

    vi.stubEnv("PLATFORM_SESSION_ID", "");
    await runCommand(buildCreateCommand(deps), [path, "--title", "R"]);
    expect(library.create).toHaveBeenCalledTimes(2);
    expect(library.create.mock.calls[1]![0]).not.toHaveProperty("sessionId");
    expect(commandOutput.stderr).toContain("no Session id");
  });

  // TEST_SCENARIO: a binary file is PUT to the upload link with the media type the server named, and the publish names the upload instead of carrying bytes.
  it("uploads a binary file and publishes its reference", async () => {
    const { deps, library, transfer } = world();
    const path = await file("arch.png", new Uint8Array([0x89, 0, 1, 2]));
    await runCommand(buildCreateCommand(deps), [path, "--title", "Diagram"]);
    expect(library.uploadUrl).toHaveBeenCalledWith({ fileName: "arch.png" });
    expect(transfer.put).toHaveBeenCalledWith(
      "https://objects.example/put",
      expect.any(Blob),
      "image/png",
    );
    expect(await transfer.put.mock.calls[0]![1].bytes()).toEqual(
      new Uint8Array([0x89, 0, 1, 2]),
    );
    expect(library.create).toHaveBeenCalledWith(
      expect.objectContaining({
        uploadRef: "library/owner/staging/u1/arch.png",
        fileName: "arch.png",
      }),
    );
    expect(library.create.mock.calls[0]![0]).not.toHaveProperty("content");
  });

  // TEST_SCENARIO: a file over the library's limit is refused before any byte is sent and before anything is published.
  it("refuses a file over the library's limit before it uploads", async () => {
    const { deps, library, transfer } = world();
    const path = await file("big.bin", new Uint8Array(65));
    await runCommand(
      buildCreateCommand(deps),
      [path, "--title", "Big"],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain("at most 64");
    expect(transfer.put).not.toHaveBeenCalled();
    expect(library.create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an interactive page is published with its page data in the same call, each piece read from its file.
  it("publishes an interactive page with its page data", async () => {
    const { deps, library } = world();
    const page = await file("page.html", "<html></html>");
    const costs = await file("costs.json", '{"total":3}');
    await runCommand(buildCreateCommand(deps), [
      page,
      "--title",
      "Costs",
      "--interactive",
      "--data",
      `data/costs.json=${costs}`,
    ]);
    expect(library.create).toHaveBeenCalledWith(
      expect.objectContaining({
        interactive: true,
        data: [{ name: "data/costs.json", content: '{"total":3}' }],
      }),
    );
  });

  // TEST_SCENARIO: page data belongs to an interactive page only, and an interactive page is never published public; both fail before any call.
  it("refuses page data without --interactive and an interactive public page", async () => {
    const { deps, library } = world();
    const page = await file("page.html", "<html></html>");
    await runCommand(
      buildCreateCommand(deps),
      [page, "--title", "x", "--data", `a.json=${page}`],
      EXIT_INVALID_INPUT,
    );
    await runCommand(
      buildCreateCommand(deps),
      [page, "--title", "x", "--interactive", "--public"],
      EXIT_INVALID_INPUT,
    );
    expect(library.create).not.toHaveBeenCalled();
  });
});

describe("dam artifact update", () => {
  // TEST_SCENARIO: a new version names the Session it comes from; a metadata change publishes no version and names none.
  it("names the Session of a new version only", async () => {
    const { deps, library } = world();
    const path = await file("report.md", "# v2\n");
    const published = await runCommand(buildUpdateCommand(deps), [
      "art-1",
      path,
      "--json",
    ]);
    expect(library.update).toHaveBeenLastCalledWith({
      id: "art-1",
      content: "# v2\n",
      sessionId: SESSION,
    });
    expect(JSON.parse(published)).toMatchObject({ id: "art-1", version: 2 });
    const renamed = await runCommand(buildUpdateCommand(deps), [
      "art-1",
      "--title",
      "Final",
      "--ungroup",
      "--json",
    ]);
    expect(library.update).toHaveBeenLastCalledWith({
      id: "art-1",
      title: "Final",
      folderId: null,
    });
    expect(JSON.parse(renamed)).toMatchObject({ id: "art-1" });
  });
});

describe("dam artifact data", () => {
  const command = (deps: ArtifactCommandDeps, name: string) =>
    buildDataCommands(deps).find((c) => c.name() === name)!;

  // TEST_SCENARIO: pieces are written from files in one call, a binary one by upload, named by the piece's name.
  it("writes pieces from files in one call", async () => {
    const { deps, library } = world();
    const intro = await file("intro.md", "hello");
    const png = await file("arch.png", new Uint8Array([0, 1]));
    await runCommand(command(deps, "set"), [
      "art-1",
      `sections/intro.md=${intro}`,
      `img/arch.png=${png}`,
    ]);
    expect(library.uploadUrl).toHaveBeenCalledWith({
      fileName: "img/arch.png",
    });
    expect(library.writePageData).toHaveBeenCalledWith({
      id: "art-1",
      pieces: [
        { name: "sections/intro.md", content: "hello" },
        {
          name: "img/arch.png",
          uploadRef: "library/owner/staging/u1/arch.png",
        },
      ],
    });
  });

  // TEST_SCENARIO: a delete names pieces by name and prefix, and one that names neither fails before any call.
  it("deletes by name and prefix, and needs one of them", async () => {
    const { deps, library } = world();
    await runCommand(command(deps, "delete"), [
      "art-1",
      "--name",
      "a.json",
      "--prefix",
      "chapters/",
    ]);
    expect(library.writePageData).toHaveBeenCalledWith({
      id: "art-1",
      deleteNames: ["a.json"],
      deletePrefixes: ["chapters/"],
    });
    await runCommand(command(deps, "delete"), ["art-1"], EXIT_INVALID_INPUT);
    expect(library.writePageData).toHaveBeenCalledTimes(1);
  });
});

describe("dam artifact download", () => {
  // TEST_SCENARIO: the bytes the download link serves are saved under the path asked for.
  it("saves the bytes of the version asked for", async () => {
    const { deps, library, transfer } = world();
    const out = join(dir, "saved.md");
    await runCommand(buildDownloadCommand(deps), [
      "art-1",
      "--version",
      "3",
      "-o",
      out,
    ]);
    expect(library.downloadUrl).toHaveBeenCalledWith({
      id: "art-1",
      version: 3,
    });
    expect(transfer.get).toHaveBeenCalledWith("https://objects.example/get");
    expect(await readFile(out, "utf8")).toBe("bytes");
  });
});

describe("dam artifact list and get", () => {
  // TEST_SCENARIO: in an agent's sandbox the list names that agent; a person at their own machine who names none lists the whole library.
  it("lists the agent's own artifacts, or the whole library", async () => {
    const { deps, library } = world();
    await runCommand(buildListCommand(deps), ["--json"]);
    expect(library.list).toHaveBeenLastCalledWith({ agentId: AGENT });
    vi.stubEnv("PLATFORM_AGENT_ID", "");
    await runCommand(buildListCommand(deps), ["--search", "report"]);
    expect(library.list).toHaveBeenLastCalledWith({ search: "report" });
  });

  // TEST_SCENARIO: get --json carries a text artifact's source, and says how to fetch a binary one instead.
  it("carries a text artifact's source, and points a binary one to download", async () => {
    const { deps, library } = world();
    const text = await runCommand(buildGetCommand(deps), ["art-1", "--json"]);
    expect(JSON.parse(text)).toMatchObject({ content: "# hi" });
    library.getContent.mockResolvedValueOnce({
      kind: "binary",
      contentType: "image/png",
      fileName: "a.png",
      content: "",
      binary: true,
      tooLarge: false,
    } as never);
    const binary = await runCommand(buildGetCommand(deps), ["art-1", "--json"]);
    expect(JSON.parse(binary)).not.toHaveProperty("content");
    expect(JSON.parse(binary).contentOmitted).toContain(
      "dam artifact download",
    );
    expect(commandOutput.stderr).toBe("");
  });
});

describe("an artifact shared with the agent", () => {
  // TEST_SCENARIO: nothing announces a share, so the list is where the agent finds it: marked, with whom it comes from and what it is for.
  it("is listed beside its own", async () => {
    const { deps, sharing } = world();
    sharing.sharedWith.mockResolvedValue([sharedArtifact()]);
    const out = await runCommand(buildListCommand(deps), []);
    expect(sharing.sharedWith).toHaveBeenCalledWith({ agentId: AGENT });
    expect(out).toContain("Weekly report");
    expect(out).toContain("shared by analyst, Ben");
    expect(out).toContain("Launch numbers — Signups of the launch");
    const json = await runCommand(buildListCommand(deps), ["--json"]);
    expect(JSON.parse(json)).toMatchObject([
      { id: "art-1" },
      { id: "art-9", sharedWithYou: true },
    ]);
  });

  // TEST_SCENARIO: the agent publishes a new version with the version it changed, through the share and never as its own artifact; anything but the content is refused before a call.
  it("takes a new version and nothing else", async () => {
    const { deps, library, sharing } = world();
    sharing.get.mockResolvedValue(sharedArtifact());
    const path = await file("numbers.md", "54\n");
    await runCommand(buildUpdateCommand(deps), [
      "art-9",
      path,
      "--base-version",
      "4",
    ]);
    expect(sharing.publish).toHaveBeenCalledWith({
      id: "art-9",
      content: "54\n",
      expectedVersion: 4,
    });
    await runCommand(
      buildUpdateCommand(deps),
      ["art-9", "--title", "Mine"],
      EXIT_INVALID_INPUT,
    );
    expect(library.update).not.toHaveBeenCalled();
    expect(sharing.publish).toHaveBeenCalledTimes(1);
  });
});
