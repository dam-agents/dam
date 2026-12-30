// TEST_OVERVIEW: Page data of an interactive page: named pieces the platform
// TEST_OVERVIEW: keeps beside the page's versions, so the page and its public
// TEST_OVERVIEW: snapshot show their content without the agent. Writes respect
// TEST_OVERVIEW: the limits, a snapshot is a list of the pieces' objects at one
// TEST_OVERVIEW: moment, and an object is deleted only when neither the current
// TEST_OVERVIEW: pieces nor the snapshot still use it.
import { describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import {
  PAGE_DATA_MAX_PIECES,
  PAGE_DATA_PIECE_MAX_BYTES,
  isPageDataName,
} from "api-server-api";

import {
  checkPieceLimits,
  pieceAddressId,
  pieceContentType,
  snapshotPieceAddresses,
  snapshotWindow,
  SNAPSHOT_MAX_WAIT_MS,
  SNAPSHOT_QUIET_MS,
  type PieceRef,
  type PieceRow,
  type SnapshotRow,
} from "../../modules/artifact-library/domain/page-data.js";
import type {
  DueSnapshot,
  PageDataRepository,
  PieceWriteSet,
} from "../../modules/artifact-library/infrastructure/page-data-repository.js";
import type { ArtifactRow } from "../../modules/artifact-library/infrastructure/artifact-library-repository.js";
import { createPageDataService } from "../../modules/artifact-library/services/page-data-service.js";
import { createArtifactSnapshotSweeper } from "../../modules/artifact-library/services/snapshot-sweeper.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";

const NOW = new Date("2026-12-07T10:00:00Z");

function page(overrides: Partial<ArtifactRow> = {}): ArtifactRow {
  return {
    id: "a1",
    owner: "o1",
    agentId: "agent-1",
    folderId: null,
    title: "Handbook",
    icon: null,
    description: null,
    slug: "slug-a",
    sourcePath: null,
    kind: "html",
    contentType: "text/html",
    fileName: "page.html",
    storageRef: "library/o1/a1/v1/page.html",
    sizeBytes: 10,
    version: 1,
    visibility: "private",
    interactive: true,
    agentRestricted: false,
    expiresAt: null,
    viewCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function memoryStore() {
  const objects = new Map<string, Buffer>();
  const store: ArtifactService = {
    maxBytes: 50 * 1024 * 1024,
    put: async ({ key, content }: { key: string; content: Buffer }) => {
      objects.set(key, content);
    },
    putStream: () => Promise.reject(new Error("not streamed here")),
    get: async (key: string) => {
      const content = objects.get(key);
      return content
        ? {
            key,
            content,
            contentType: "",
            sizeBytes: content.byteLength,
            createdAt: NOW,
          }
        : null;
    },
    getStream: () => Promise.resolve(null),
    getRange: () => Promise.resolve(null),
    exists: async (key: string) => objects.has(key),
    delete: async (key: string) => {
      objects.delete(key);
    },
    createUploadUrl: () => Promise.resolve(null),
    verifyUpload: () => Promise.reject(new Error("no uploads")),
    stat: () => Promise.resolve(null),
    createDownloadUrl: () => Promise.resolve(null),
    createAgentDownloadUrl: () => Promise.resolve(null),
  } as unknown as ArtifactService;
  return { store, objects };
}

function memoryRepo() {
  let pieces: PieceRow[] = [];
  let snapshot: SnapshotRow | null = null;
  const due = new Map<string, { first: Date; last: Date }>();
  const repo: PageDataRepository = {
    listPieces: async (_id, prefix) =>
      pieces.filter((p) => !prefix || p.name.startsWith(prefix)),
    getPiece: async (_id, name) => pieces.find((p) => p.name === name) ?? null,
    async writePieces(artifactId, plan: (c: PieceRow[]) => PieceWriteSet, now) {
      const set = plan(pieces);
      const dropped = new Set<string>();
      const replaced = (p: PieceRow) =>
        set.put.some((q) => q.name === p.name && q.storageRef !== p.storageRef);
      const deleted = (p: PieceRow) =>
        set.deleteNames.includes(p.name) ||
        set.deletePrefixes.some((prefix) => p.name.startsWith(prefix));
      for (const p of pieces)
        if (replaced(p) || deleted(p)) dropped.add(p.storageRef);
      pieces = pieces.filter((p) => !deleted(p));
      for (const p of set.put)
        pieces = [
          ...pieces.filter((x) => x.name !== p.name),
          { ...p, artifactId, updatedAt: now },
        ];
      const live = new Set(pieces.map((p) => p.storageRef));
      const kept = new Set(snapshot?.pieces.map((p) => p.storageRef) ?? []);
      return {
        pieces,
        unreferenced: [...dropped].filter((r) => !live.has(r) && !kept.has(r)),
      };
    },
    markChanged: async (artifactId, now) => {
      const before = due.get(artifactId);
      due.set(artifactId, { first: before?.first ?? now, last: now });
    },
    listDue: async (quietBefore, waitedBefore) =>
      [...due.entries()]
        .filter(([, d]) => d.last <= quietBefore || d.first <= waitedBefore)
        .map(([artifactId, d]): DueSnapshot => ({
          artifactId,
          lastChangeAt: d.last,
        })),
    async takeSnapshot(artifactId, settledAt, now) {
      const previous = new Set(snapshot?.pieces.map((p) => p.storageRef) ?? []);
      const refs: PieceRef[] = pieces.map(
        ({ name, storageRef, contentType, sizeBytes }) => ({
          name,
          storageRef,
          contentType,
          sizeBytes,
        }),
      );
      snapshot = {
        artifactId,
        version: 1,
        storageRef: "html",
        pieces: refs,
        takenAt: now,
      };
      const d = due.get(artifactId);
      if (d && (!settledAt || d.last <= settledAt)) due.delete(artifactId);
      const live = new Set(refs.map((p) => p.storageRef));
      return {
        snapshot,
        unreferenced: [...previous].filter((r) => !live.has(r)),
      };
    },
    getSnapshot: async () => snapshot,
  };
  return { repo, due };
}

function serviceWith() {
  const { store, objects } = memoryStore();
  const { repo, due } = memoryRepo();
  const service = createPageDataService({
    repo,
    artifacts: store,
    owner: "o1",
    now: () => NOW,
  });
  return { service, objects, repo, due, store };
}

describe("page data names and types", () => {
  it.each(["toc.json", "sections/intro.md", "img/a-b_c.v2.png"])(
    "takes the name %j",
    (name) => expect(isPageDataName(name)).toBe(true),
  );

  it.each([
    "",
    "/abs",
    "a//b",
    "../up",
    "a/./b",
    "space name",
    "x".repeat(201),
  ])("refuses the name %j", (name) => expect(isPageDataName(name)).toBe(false));

  it("guesses the media type from the name, text for inline content", () => {
    expect(pieceContentType("data/costs.json", undefined, true)).toBe(
      "application/json",
    );
    expect(pieceContentType("img/arch.png", undefined, false)).toBe(
      "image/png",
    );
    expect(pieceContentType("notes", undefined, true)).toMatch(/^text\/plain/);
    expect(pieceContentType("blob", undefined, false)).toBe(
      "application/octet-stream",
    );
    expect(pieceContentType("x.json", "text/csv", true)).toBe("text/csv");
  });
});

describe("page data limits", () => {
  const ref = (name: string, sizeBytes: number): PieceRef => ({
    name,
    sizeBytes,
    storageRef: name,
    contentType: "text/plain",
  });

  it("refuses a piece over the piece limit", () => {
    const result = checkPieceLimits(
      [],
      [ref("big", PAGE_DATA_PIECE_MAX_BYTES + 1)],
      () => false,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { kind: "piece-too-large" },
    });
  });

  it("counts pieces after deletes, so replacing a full page fits", () => {
    const full = Array.from({ length: PAGE_DATA_MAX_PIECES }, (_, i) =>
      ref(`p${i}`, 1),
    );
    expect(checkPieceLimits(full, [ref("new", 1)], () => false).ok).toBe(false);
    expect(checkPieceLimits(full, [ref("new", 1)], (n) => n === "p0").ok).toBe(
      true,
    );
  });

  it("refuses data over the page's total", () => {
    const nine = Array.from({ length: 5 }, (_, i) =>
      ref(`p${i}`, 10 * 1024 * 1024),
    );
    const result = checkPieceLimits(nine, [ref("one-more", 1)], () => false);
    expect(result).toMatchObject({
      ok: false,
      error: { kind: "total-too-large" },
    });
  });
});

describe("page data writes", () => {
  it("stores inline pieces and marks the page for a snapshot", async () => {
    const { service, objects, due } = serviceWith();
    const pieces = await service.write(page(), {
      pieces: [
        { name: "toc.json", content: "[]" },
        { name: "intro.md", content: "# Hi" },
      ],
    });
    expect(pieces.map((p) => p.name).sort()).toEqual(["intro.md", "toc.json"]);
    expect(objects.size).toBe(2);
    expect(due.has("a1")).toBe(true);
  });

  it("only takes page data for an interactive HTML page", async () => {
    const { service } = serviceWith();
    await expect(
      service.write(page({ interactive: false }), {
        pieces: [{ name: "a", content: "x" }],
      }),
    ).rejects.toBeInstanceOf(TRPCError);
  });

  /**
   * TEST_SCENARIO: A write that the limits refuse leaves nothing behind: the
   * objects it already stored for the call are deleted, and the page's
   * pieces stay as they were.
   */
  it("deletes what it stored when the limits refuse the write", async () => {
    const { service, objects } = serviceWith();
    for (let from = 0; from < PAGE_DATA_MAX_PIECES; from += 200)
      await service.write(page(), {
        pieces: Array.from({ length: 200 }, (_, i) => ({
          name: `p${from + i}`,
          content: "x",
        })),
      });
    expect(objects.size).toBe(PAGE_DATA_MAX_PIECES);
    await expect(
      service.write(page(), { pieces: [{ name: "one-more", content: "x" }] }),
    ).rejects.toThrow(/at most/);
    expect(objects.size).toBe(PAGE_DATA_MAX_PIECES);
    expect(await service.list(page())).toHaveLength(PAGE_DATA_MAX_PIECES);
  });

  /**
   * TEST_SCENARIO: The agent replaces a piece that the current snapshot
   * still shows. The old object must stay until the next snapshot no longer
   * uses it, so the public link never points at a deleted object; then it is
   * deleted.
   */
  it("keeps an object the snapshot uses until the next snapshot drops it", async () => {
    const { service, objects, repo } = serviceWith();
    await service.write(page(), {
      pieces: [{ name: "intro.md", content: "one" }],
    });
    await service.snapshotNow(page());
    await service.write(page(), {
      pieces: [{ name: "intro.md", content: "two" }],
    });
    expect(objects.size).toBe(2);
    const outcome = await repo.takeSnapshot("a1", null, NOW);
    expect(outcome?.unreferenced).toHaveLength(1);
  });

  /**
   * TEST_SCENARIO: A version is published with page data. The data is
   * stored and checked first, before the version exists, so a version that
   * is refused or fails afterwards can drop that data without a trace.
   */
  it("discards prepared data that is never committed", async () => {
    const { service, objects } = serviceWith();
    const prepared = await service.prepare("a1", {
      pieces: [{ name: "intro.md", content: "draft" }],
    });
    expect(objects.size).toBe(1);
    await service.discard(prepared);
    expect(objects.size).toBe(0);
    expect(await service.list(page())).toHaveLength(0);
  });

  it("deletes a replaced object at once when no snapshot uses it", async () => {
    const { service, objects } = serviceWith();
    await service.write(page(), {
      pieces: [{ name: "intro.md", content: "one" }],
    });
    await service.write(page(), {
      pieces: [{ name: "intro.md", content: "two" }],
    });
    expect(objects.size).toBe(1);
  });

  it("deletes pieces by name and by prefix", async () => {
    const { service } = serviceWith();
    await service.write(page(), {
      pieces: [
        { name: "chapters/one.md", content: "1" },
        { name: "chapters/two.md", content: "2" },
        { name: "toc.json", content: "[]" },
      ],
    });
    const left = await service.write(page(), { deletePrefixes: ["chapters/"] });
    expect(left.map((p) => p.name)).toEqual(["toc.json"]);
  });
});

describe("page data reads", () => {
  it("reads a piece as text and answers not-found for a missing one", async () => {
    const { service } = serviceWith();
    await service.write(page(), {
      pieces: [{ name: "intro.md", content: "Hi" }],
    });
    await expect(service.read(page(), "intro.md")).resolves.toMatchObject({
      ok: true,
      encoding: "utf8",
      body: "Hi",
    });
    await expect(service.read(page(), "missing.md")).resolves.toEqual({
      ok: false,
      reason: "not-found",
    });
  });

  it("reads a snapshot's pieces from the snapshot, not the current data", async () => {
    const { service } = serviceWith();
    await service.write(page(), {
      pieces: [{ name: "intro.md", content: "old" }],
    });
    const snapshot = await service.snapshotNow(page());
    await service.write(page(), {
      pieces: [{ name: "intro.md", content: "new" }],
    });
    await expect(
      service.readSnapshotPiece(snapshot!, "intro.md"),
    ).resolves.toMatchObject({
      body: "old",
    });
    expect(service.listSnapshotNames(snapshot!, "in")).toEqual({
      ok: true,
      names: ["intro.md"],
    });
  });

  /**
   * TEST_SCENARIO: The public snapshot reads each piece at its own address on
   * the content host. The address names the piece's object by a hash, so it
   * never shows the storage key, and it changes when the object does, so a
   * browser may keep it forever.
   */
  it("gives each snapshot piece a stable address that hides the storage key", async () => {
    const { service } = serviceWith();
    await service.write(page(), {
      pieces: [{ name: "img/a b.png", content: "x" }],
    });
    const snapshot = await service.snapshotNow(page());
    const addresses = snapshotPieceAddresses("slug-a", snapshot!.pieces);
    const address = addresses["img/a b.png"]!;
    expect(address).toMatch(/^\/a\/slug-a\/p\/[0-9a-f]{32}\/img\/a%20b\.png$/);
    expect(address).not.toContain("library/");
    const id = pieceAddressId(snapshot!.pieces[0]!.storageRef);
    await expect(
      service.snapshotPieceBytes(snapshot!, id),
    ).resolves.toMatchObject({
      content: Buffer.from("x"),
    });
    await expect(
      service.snapshotPieceBytes(snapshot!, "0".repeat(32)),
    ).resolves.toBeNull();
  });
});

describe("snapshot timing", () => {
  it("waits for quiet, but never longer than the maximum wait", () => {
    const { quietBefore, waitedBefore } = snapshotWindow(NOW);
    expect(NOW.getTime() - quietBefore.getTime()).toBe(SNAPSHOT_QUIET_MS);
    expect(NOW.getTime() - waitedBefore.getTime()).toBe(SNAPSHOT_MAX_WAIT_MS);
  });

  /**
   * TEST_SCENARIO: The sweeper takes a snapshot of every page whose changes
   * settled, deletes the objects the new snapshot no longer uses, and leaves
   * a page that keeps changing for a later tick unless it waited too long.
   */
  it("snapshots settled pages and cleans up what the old snapshot used", async () => {
    const { store, objects } = memoryStore();
    const { repo } = memoryRepo();
    const service = createPageDataService({
      repo,
      artifacts: store,
      owner: "o1",
      now: () => NOW,
    });
    await service.write(page(), {
      pieces: [{ name: "intro.md", content: "one" }],
    });
    await service.snapshotNow(page());
    await service.write(page(), {
      pieces: [{ name: "intro.md", content: "two" }],
    });
    const early = createArtifactSnapshotSweeper({
      repo,
      artifacts: store,
      batchSize: 10,
      now: () => new Date(NOW.getTime() + 5_000),
    });
    await expect(early.tick()).resolves.toBe(0);
    const deleteSpy = vi.spyOn(store, "delete");
    const later = createArtifactSnapshotSweeper({
      repo,
      artifacts: store,
      batchSize: 10,
      now: () => new Date(NOW.getTime() + SNAPSHOT_QUIET_MS + 1),
    });
    await expect(later.tick()).resolves.toBe(1);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(objects.size).toBe(1);
  });
});
