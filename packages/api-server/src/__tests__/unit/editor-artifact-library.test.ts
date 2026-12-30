// TEST_OVERVIEW: the Artifact Library as an Agent Editor uses it (#6093): their own library also lists the artifacts of the Agents shared with them, the owner's folders stay the owner's, and what the editor asks the Agent carries the editor's name. An editor's open tabs also hear of a change.
import { describe, expect, it, vi } from "vitest";
import type { ArtifactRow } from "../../modules/artifact-library/infrastructure/artifact-library-repository.js";
import {
  createArtifactLibraryService,
  type ArtifactLibraryDeps,
} from "../../modules/artifact-library/services/artifact-library-service.js";
import { createEditorFanoutBus } from "../../modules/live-events/infrastructure/editor-fanout-bus.js";
import { editorAudience } from "../../modules/live-events/services/live-events-service.js";

const row = (id: string, over: Partial<ArtifactRow>): ArtifactRow => ({
  id,
  owner: "ben",
  agentId: null,
  folderId: null,
  title: id,
  icon: null,
  description: null,
  slug: id,
  sourcePath: null,
  kind: "html",
  contentType: "text/html",
  fileName: `${id}.html`,
  storageRef: id,
  sizeBytes: 1,
  version: 1,
  visibility: "private",
  interactive: true,
  agentRestricted: false,
  expiresAt: null,
  viewCount: 0,
  createdAt: new Date("2026-12-01"),
  updatedAt: new Date("2026-12-01"),
  ...over,
});

const ROWS = [
  row("mine", { folderId: "bens" }),
  row("report", {
    owner: "ada",
    agentId: "triage",
    folderId: "adas",
    createdAt: new Date("2026-12-02"),
  }),
  row("private", { owner: "ada", agentId: "scratch" }),
];

function library(deps: Partial<ArtifactLibraryDeps>) {
  const deliver = vi.fn(async () => ({ ok: true, sessionId: "s1" }));
  const repo = {
    getArtifact: async (id: string, owner: string) =>
      ROWS.find((r) => r.id === id && r.owner === owner) ?? null,
    listArtifacts: async (q: { owner: string; agentId?: string }) =>
      ROWS.filter(
        (r) =>
          r.owner === q.owner &&
          (q.agentId === undefined || r.agentId === q.agentId),
      ),
    listViewers: async () => [],
    listViewersForMany: async () => new Map(),
  };
  const service = createArtifactLibraryService({
    repo,
    prompts: { deliver },
    surface: "ui",
    shareBaseUrl: "https://share.test",
    ...deps,
  } as unknown as ArtifactLibraryDeps);
  return { service, deliver };
}

const BEN_ON_TRIAGE = {
  owner: "ada",
  scope: { kind: "agent", agentId: "triage" },
  editor: { id: "ben", email: "ben@example.com" },
} as const;

describe("an Agent Editor's Artifact Library", () => {
  // TEST_SCENARIO: Ben lists his library. Triage, which Ada shares with him, published a newer report: it is listed first, in no folder, and nothing of Ada's other Agent is.
  it("lists the artifacts of the Agents shared with them", async () => {
    const { service } = library({
      owner: "ben",
      sharedAgents: async () => [{ agentId: "triage", owner: "ada" }],
    });
    const listed = await service.list({});
    expect(listed.map(({ id, folderId }) => ({ id, folderId }))).toEqual([
      { id: "report", folderId: null },
      { id: "mine", folderId: "bens" },
    ]);
  });

  // TEST_SCENARIO: Ben moves triage's report out of Ada's folder: refused, as the folder is Ada's.
  it("leaves the owner's folders alone", async () => {
    const { service } = library(BEN_ON_TRIAGE);
    await expect(
      service.update("report", { folderId: null }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  // TEST_SCENARIO: Ben clicks a button on triage's page. The prompt goes to his own Session and names him, never the owner.
  it("asks the Agent in the editor's own name", async () => {
    const { service, deliver } = library(BEN_ON_TRIAGE);
    await service.sendPrompt(
      { artifactId: "report", prompt: "go" },
      { agentIds: ["triage"] },
    );
    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionKey: "artifact:report:ben",
        sessionTitle: "ben@example.com · report",
        prompt: expect.stringMatching(/^ben@example\.com, who edits you/),
      }),
    );
  });

  // TEST_SCENARIO: triage publishes while Ben has the app open: his tabs get the same hint as Ada's.
  it("hears of a Shared Agent's new artifact", async () => {
    const publish = vi.fn();
    const bus = createEditorFanoutBus(
      { publish, subscribe: () => () => {} },
      async () => ["ben@example.com"],
      () => {},
    );
    const hint = {
      topic: "artifacts",
      artifactId: "report",
      agentId: "triage",
    } as const;
    bus.publish("ada", hint);
    await vi.waitFor(() =>
      expect(publish).toHaveBeenCalledWith(
        editorAudience("ben@example.com"),
        hint,
      ),
    );
  });
});
