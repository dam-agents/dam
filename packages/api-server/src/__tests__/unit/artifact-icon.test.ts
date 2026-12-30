// TEST_OVERVIEW: An artifact carries the icon its Agent picked, one emoji. The
// TEST_OVERVIEW: library keeps it across versions, the agent's commands take it,
// TEST_OVERVIEW: and the framed document carries it as its favicon. The share
// TEST_OVERVIEW: page's tab icon is tested with the share viewer app.
import { describe, expect, it } from "vitest";

import { artifactIconSvg, isArtifactIcon } from "api-server-api";
import type {
  ArtifactLibraryRepository,
  ArtifactRow,
} from "../../modules/artifact-library/infrastructure/artifact-library-repository.js";
import { createArtifactLibraryService } from "../../modules/artifact-library/services/artifact-library-service.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import { renderTextKindInner } from "../../modules/artifact-library/viewer/renderer.js";
import { pageDataStub } from "../helpers/page-data-stub.js";
import { createStaticPages } from "../../modules/artifact-library/infrastructure/static-page-renderer.js";
import { scanPageScripts } from "../../modules/artifact-library/infrastructure/page-script-scanner.js";

function faviconHref(html: string): string | null {
  const match = html.match(/<link rel="icon" href="([^"]*)"\/>/);
  return match ? match[1]!.replaceAll("&amp;", "&") : null;
}

function faviconSvg(html: string): string | null {
  const href = faviconHref(html);
  if (href === null) return null;
  expect(href.startsWith("data:image/svg+xml,")).toBe(true);
  return decodeURIComponent(href.slice("data:image/svg+xml,".length));
}

describe("the icon an agent may pick", () => {
  it.each(["📈", "🗓️", "👩‍💻", "🇨🇿", "1️⃣", "👍🏽", "🤷🏽‍♀️", "❤️"])(
    "takes the emoji %j",
    (icon) => {
      expect(isArtifactIcon(icon)).toBe(true);
    },
  );

  // TEST_SCENARIO: The agent wrote something that is not exactly one emoji, such as two emoji, a word or markup; it is refused, so a stored icon always draws.
  it.each(["", "📈📊", "chart-line", "a", " 📈", "<script>"])(
    "refuses %j",
    (raw) => {
      expect(isArtifactIcon(raw)).toBe(false);
    },
  );

  it("draws an emoji as text, and nothing for a value that is no icon", () => {
    expect(artifactIconSvg("📈")).toContain(">📈</text>");
    expect(artifactIconSvg("<b>")).toBeNull();
  });
});

describe("the favicon of an artifact's pages", () => {
  it.each(["html", "jsx", "markdown", "code"] as const)(
    "is in the framed %s document too",
    (kind) => {
      const html = renderTextKindInner(kind, "<p>x</p>", {
        title: "T",
        icon: "📋",
        fileName: "t.txt",
        sealed: false,
      });
      expect(faviconSvg(html)).toContain(">📋</text>");
    },
  );

  // TEST_SCENARIO: The agent's own HTML already names a favicon; the artifact's icon does not add a second one beside it.
  it("leaves an HTML artifact's own favicon alone", () => {
    const html = renderTextKindInner(
      "html",
      `<html><head><link rel="shortcut icon" href="https://example.com/i.png"></head></html>`,
      { title: "T", icon: "📋", fileName: "t.html", sealed: false },
    );
    expect(faviconHref(html)).toBeNull();
    expect(html).toContain("https://example.com/i.png");
  });
});

function row(overrides: Partial<ArtifactRow> = {}): ArtifactRow {
  return {
    id: "a1",
    owner: "o1",
    agentId: "agent-1",
    folderId: null,
    sourcePath: null,
    icon: null,
    description: null,
    title: "Costs",
    slug: "slug-a",
    kind: "html",
    contentType: "text/html",
    fileName: "costs.html",
    storageRef: "library/o1/a1/v1/costs.html",
    sizeBytes: 10,
    version: 1,
    visibility: "private",
    interactive: false,
    agentRestricted: false,
    expiresAt: null,
    viewCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function serviceOver(rows: ArtifactRow[]) {
  const apply = (id: string, patch: Partial<ArtifactRow>) => {
    const found = rows.find((r) => r.id === id);
    if (!found) return Promise.resolve(null);
    Object.assign(found, patch);
    return Promise.resolve(found);
  };
  const repo = new Proxy({} as ArtifactLibraryRepository, {
    get: (_target, method: string) => {
      if (method === "insertArtifact")
        return (inserted: ArtifactRow) => {
          const created = row(inserted);
          rows.push(created);
          return Promise.resolve(created);
        };
      if (method === "getArtifact")
        return (id: string) =>
          Promise.resolve(rows.find((r) => r.id === id) ?? null);
      if (method === "updateArtifact")
        return (id: string, _owner: string, patch: Partial<ArtifactRow>) =>
          apply(id, patch);
      if (method === "advanceVersion")
        return (
          id: string,
          _owner: string,
          _expected: number,
          patch: Partial<ArtifactRow>,
        ) => apply(id, patch);
      if (method === "listViewers") return () => Promise.resolve([]);
      if (method === "getVersion") return () => Promise.resolve(null);
      throw new Error(`${method} is not expected`);
    },
  });
  const artifacts = {
    put: () => Promise.resolve(),
  } as unknown as ArtifactService;
  return createArtifactLibraryService({
    staticPages: createStaticPages({
      insideHosts: [],
      leaving: "/leaving",
      self: "",
    }),
    pageData: pageDataStub(),
    scanPage: scanPageScripts,
    repo,
    artifacts,
    owner: "o1",
    shareBaseUrl: "https://share.example.com",
    surface: "mcp",
    ensureReady: () => Promise.resolve(),
    agentApi: { request: () => Promise.reject(new Error("unused")) },
    prompts: { deliver: () => Promise.reject(new Error("unused")) },
    sealed: () => Promise.resolve(false),
    describeAgent: async () => null,
    agentResource: async () => null,
    isRestrictedAgent: async () => false,
    conversations: {
      spendHeld: () => Promise.reject(new Error("unused")),
      pagePick: () => Promise.reject(new Error("unused")),
      channelPair: () => Promise.reject(new Error("unused")),
      settled: () => Promise.reject(new Error("unused")),
      sessions: () => Promise.reject(new Error("unused")),
    },
  });
}

describe("the library keeps an artifact's icon", () => {
  it("stores the icon an agent publishes with", async () => {
    const created = await serviceOver([]).create(
      { title: "Costs", icon: " 📈 ", content: "<p>1</p>", kind: "html" },
      { author: "agent", agentId: "agent-1" },
    );
    expect(created.icon).toBe("📈");
  });

  // TEST_SCENARIO: An agent on an older skill, or one that leaves the icon out, still publishes; the artifact has no icon until the agent or the owner gives it one.
  it("publishes without an icon", async () => {
    const created = await serviceOver([]).create(
      { title: "Costs", content: "<p>1</p>", kind: "html" },
      { author: "agent", agentId: "agent-1" },
    );
    expect(created.icon).toBeNull();
  });

  it("refuses a publish whose icon is no icon", async () => {
    const service = serviceOver([]);
    await expect(
      service.create(
        {
          title: "Costs",
          icon: "chart-line",
          content: "<p>1</p>",
          kind: "html",
        },
        { author: "agent", agentId: "agent-1" },
      ),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  // TEST_SCENARIO: The agent publishes a new version and names no icon; the artifact's tab keeps the icon it had.
  it("keeps the icon across a new version", async () => {
    const rows = [row({ icon: "✅" })];
    const updated = await serviceOver(rows).update(
      "a1",
      { content: "<p>2</p>" },
      { agentId: "agent-1" },
    );
    expect(updated).toMatchObject({ version: 2, icon: "✅" });
  });

  // TEST_SCENARIO: The owner clears a bad pick in the app; the artifact has no icon again, and its tabs show the brand icon.
  it("clears the icon on an update with null", async () => {
    const rows = [row({ icon: "✅" })];
    const updated = await serviceOver(rows).update(
      "a1",
      { icon: null },
      { user: true },
    );
    expect(updated.icon).toBeNull();
  });

  it("gives an artifact without an icon one on update", async () => {
    const rows = [row()];
    const updated = await serviceOver(rows).update("a1", { icon: "🧾" });
    expect(updated.icon).toBe("🧾");
  });
});
