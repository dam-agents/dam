import type { ArtifactFolder, LibraryArtifact } from "api-server-api";
import { describe, expect, test } from "vitest";

import {
  groupArtifactsByFolder,
  UNGROUPED_KEY,
} from "../../modules/artifacts/lib/group-artifacts.js";

const artifact = (id: string, folderId: string | null): LibraryArtifact => ({
  id,
  sourcePath: null,
  icon: null,
  description: null,
  title: id,
  slug: id,
  kind: "markdown",
  contentType: "text/markdown",
  fileName: `${id}.md`,
  sizeBytes: 1,
  version: 1,
  folderId,
  agentId: null,
  visibility: "private",
  interactive: false,
  viewers: [],
  expiresAt: null,
  viewCount: 0,
  shareUrl: null,
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
});

const folder = (id: string, name = id): ArtifactFolder => ({
  id,
  name,
  slug: id,
  artifactCount: 0,
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
});

/**
 * TEST_OVERVIEW: grouping for the folder-aware artifact lists — every user
 * folder is a group (empty included), Ungrouped comes last, and no artifact is ever dropped
 * even when its folder is unknown to the folders list. An agent-scoped list can omit the
 * folders that hold none of its artifacts, except the ones it is told to keep.
 */
describe("groupArtifactsByFolder", () => {
  test("lists every user folder, empty ones included, with Ungrouped last", () => {
    const groups = groupArtifactsByFolder(
      [artifact("a1", "f1"), artifact("a2", null)],
      [folder("f1"), folder("f2")],
    );
    expect(groups.map((g) => g.key)).toEqual(["f1", "f2", UNGROUPED_KEY]);
    expect(groups[1]?.artifacts).toEqual([]);
    expect(groups[2]?.artifacts.map((a) => a.id)).toEqual(["a2"]);
  });

  test("omits an empty Ungrouped", () => {
    expect(groupArtifactsByFolder([], [folder("f1")])).toHaveLength(1);
  });

  test("omits folders with no artifacts when omitEmptyFolders", () => {
    const groups = groupArtifactsByFolder(
      [artifact("a1", "f2"), artifact("a2", null)],
      [folder("f1"), folder("f2"), folder("f3")],
      { omitEmptyFolders: true },
    );
    expect(groups.map((g) => g.key)).toEqual(["f2", UNGROUPED_KEY]);
  });

  test("keeps an empty folder named in keepFolderIds", () => {
    const groups = groupArtifactsByFolder(
      [artifact("a1", "f2")],
      [folder("f1"), folder("f2"), folder("f3")],
      { omitEmptyFolders: true, keepFolderIds: new Set(["f3"]) },
    );
    expect(groups.map((g) => g.key)).toEqual(["f2", "f3"]);
    expect(groups[1]?.artifacts).toEqual([]);
  });

  test("never drops an artifact whose folder is missing from the folders list", () => {
    const groups = groupArtifactsByFolder(
      [artifact("a1", "gone"), artifact("a2", null)],
      [],
    );
    expect(groups.map((g) => g.key)).toEqual([UNGROUPED_KEY]);
    expect(groups[0]?.artifacts.map((a) => a.id)).toEqual(["a1", "a2"]);
  });
});
