import { runInNewContext } from "node:vm";
import { Hono } from "hono";
import { ARTIFACT_BLOCKED_TYPE } from "api-server-api";
import { describe, expect, it } from "vitest";

import { createByLinkHostGate } from "../../modules/artifact-library/viewer/by-link-host-gate.js";
import {
  ARTIFACT_PROMPT_TYPE,
  ARTIFACT_REQUEST_TYPE,
  artifactIconDataUrl,
} from "api-server-api";

import { SNAPSHOT_BRIDGE_REFUSAL } from "../../modules/artifact-library/viewer/bridge-shim.js";
import { pageDataStub } from "../helpers/page-data-stub.js";
import { createContentApp } from "../../modules/artifact-library/viewer/content-app.js";
import { createShareAuthRoutes } from "../../modules/artifact-library/viewer/share-auth-routes.js";
import type { ShareAuthService } from "../../modules/artifact-library/services/share-auth-service.js";
import { createShareViewerApp } from "../../modules/artifact-library/viewer/viewer-app.js";
import type {
  FolderResolution,
  ShareViewerService,
  SharedResolution,
} from "../../modules/artifact-library/services/share-viewer-service.js";
import type { ArtifactRow } from "../../modules/artifact-library/infrastructure/artifact-library-repository.js";
import type { ShareBridgeService } from "../../modules/artifact-library/services/share-bridge-service.js";
import {
  createRelayTokenService,
  createRenderTokenService,
  type RenderTokenService,
} from "../../modules/artifact-library/services/grant-token-service.js";
import {
  shareSessionCookie,
  type ShareSession,
} from "../../modules/artifact-library/domain/share-session.js";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { sealPolicy } from "../../modules/artifact-library/domain/page-seal.js";
import { ARTIFACT_BLOCK_REPORTER } from "../../modules/artifact-library/viewer/block-reporter.js";
import {
  SHARE_BLOCKED_NOTICE,
  SHARE_BLOCKED_NOTICE_BODY,
} from "../../modules/artifact-library/viewer/renderer.js";
import { createStaticPages } from "../../modules/artifact-library/infrastructure/static-page-renderer.js";
import type { AgentFavicon } from "../../modules/artifact-library/infrastructure/agent-favicon.js";

function artifactRow(overrides: Partial<ArtifactRow> = {}): ArtifactRow {
  return {
    id: "a1",
    owner: "o1",
    agentId: "agent-1",
    folderId: null,
    sourcePath: null,
    icon: null,
    description: null,
    title: "Weekly digest",
    slug: "slug-a",
    kind: "html",
    contentType: "text/html",
    fileName: "digest.html",
    storageRef: "library/o1/a1/v1/digest.html",
    sizeBytes: 64,
    version: 1,
    visibility: "public",
    interactive: false,
    agentRestricted: false,
    expiresAt: null,
    viewCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function fakeViewer(
  overrides: Partial<ShareViewerService>,
): ShareViewerService {
  return {
    resolveArtifact: () => Promise.resolve({ state: "not-found" }),
    resolveFolder: () =>
      Promise.resolve({ state: "not-found" } as FolderResolution),
    canView: () => Promise.resolve("deny"),
    content: () =>
      Promise.resolve({
        content: Buffer.from("<h1>hello</h1><script>alert(1)</script>"),
        contentType: "text/html",
        sizeBytes: 40,
      }),
    contentStream: () =>
      Promise.resolve({
        stream: new Blob([
          Buffer.from("<h1>hello</h1><script>alert(1)</script>"),
        ]).stream(),
        contentType: "text/html",
        sizeBytes: 40,
      }),
    recordView: () => {},
    ...overrides,
  };
}

function publicViewer(overrides: Partial<ShareViewerService> = {}) {
  return fakeViewer({
    resolveArtifact: () =>
      Promise.resolve({
        state: "ok",
        artifact: artifactRow(),
      } satisfies SharedResolution),
    ...overrides,
  });
}

let clock = 1_000_000;
const renderTokens = createRenderTokenService({
  grants: createMemoryTtlStore(60_000, () => clock),
});

const sessions = new Map<string, ShareSession>();
const auth = {
  getSession: (id: string) => Promise.resolve(sessions.get(id) ?? null),
};

const unusedBridge: ShareBridgeService = {
  request: () => Promise.reject(new Error("no bridge call expected")),
  prompt: () => Promise.reject(new Error("no bridge call expected")),
  refuse: () => {},
};

interface PageDeps {
  agentState?: (agentId: string) => Promise<"live" | "disabled" | "deleted">;
  pageData?: ReturnType<typeof pageDataStub>;
  sealed?: (ownerSub: string) => Promise<boolean>;
}

function appWith(
  viewer: ShareViewerService,
  tokens: Pick<RenderTokenService, "mint"> = renderTokens,
  agentFavicon: AgentFavicon = () => Promise.resolve(null),
  page: PageDeps = {},
) {
  return createShareViewerApp({
    viewer,
    auth,
    sessionCookie: shareSessionCookie("https://share.example.com"),
    renderTokens: tokens,
    relayTokens: createRelayTokenService({
      grants: createMemoryTtlStore(60_000, () => clock),
    }),
    brandName: "Platform",
    uiBaseUrl: "http://app.localhost",
    contentBaseUrl: "https://content.example.com",
    shareBaseUrl: "https://share.example.com",
    bridge: unusedBridge,
    pageData: page.pageData ?? pageDataStub(),
    agentState: page.agentState ?? (() => Promise.resolve("live" as const)),
    agentFavicon,
    sealed: page.sealed ?? (() => Promise.resolve(false)),
  });
}

const SNAPSHOT_TAKEN_AT = new Date("2026-12-04T10:00:00Z");

function snapshotPageData(
  pieces: { name: string; storageRef: string }[] = [],
): ReturnType<typeof pageDataStub> {
  const stub = pageDataStub();
  const snapshot = {
    artifactId: "a1",
    version: 1,
    storageRef: "library/owner/a/v1/page.html",
    pieces: pieces.map((p) => ({
      ...p,
      contentType: "image/png",
      sizeBytes: 3,
    })),
    takenAt: SNAPSHOT_TAKEN_AT,
  };
  return {
    ...stub,
    snapshot: () => Promise.resolve(snapshot),
    snapshotPieceBytes: () =>
      Promise.resolve(
        snapshot.pieces.length > 0
          ? { content: Buffer.from("png"), contentType: "image/png" }
          : null,
      ),
  };
}

function contentAppWith(viewer: ShareViewerService, page: PageDeps = {}) {
  return createContentApp({
    staticPages: createStaticPages({
      insideHosts: [],
      leaving: "/leaving",
      self: "",
    }),
    viewer,
    renderTokens,
    pageData: page.pageData ?? snapshotPageData(),
    agentState: page.agentState ?? (() => Promise.resolve("live" as const)),
    shareBaseUrl: "https://share.example.com",
    sealed: page.sealed ?? (() => Promise.resolve(false)),
  });
}

function fakeLocation() {
  return {
    hash: "",
    replaced: "",
    replace(url: string) {
      this.replaced = url;
    },
  };
}

function runPageScript(
  html: string,
  marker: string,
  frame: object,
  hash: string,
) {
  const script = html
    .split("<script>")
    .slice(1)
    .map((part) => part.split("</script>")[0]!)
    .find((body) => body.includes(marker))!;
  const listeners: Record<string, () => void> = {};
  const location = { ...fakeLocation(), hash };
  new Function("document", "window", "location", script)(
    { querySelector: () => frame },
    {
      addEventListener: (type: string, fn: () => void) => {
        listeners[type] = fn;
      },
    },
    location,
  );
  return { location, listeners };
}

describe("share viewer app", () => {
  it("frames a public artifact from the content origin, never inline", async () => {
    const app = appWith(publicViewer());
    const res = await app.request("/a/slug-a");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("sandbox=");
    expect(html).toContain('src="https://content.example.com/a/slug-a?v=1"');
    expect(html).not.toContain("srcdoc=");
    expect(html).not.toContain("<h1>hello</h1>");
    expect(html).toContain(
      '<link rel="icon" type="image/svg+xml" href="/brand/icon.svg"/>',
    );
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Content-Security-Policy")).not.toContain("sandbox");
  });

  // TEST_SCENARIO: The tab shows the avatar of the Agent that published the artifact; an uploaded artifact has no Agent and keeps the brand icon.
  it("shows the publishing Agent's avatar as the tab icon", async () => {
    const asked: string[] = [];
    const favicon: AgentFavicon = (agentId, owner) => {
      asked.push(`${owner}/${agentId}`);
      return Promise.resolve("data:image/svg+xml,%3Csvg%2F%3E");
    };
    const published = await (
      await appWith(publicViewer(), renderTokens, favicon).request("/a/slug-a")
    ).text();
    expect(published).toContain(
      '<link rel="icon" href="data:image/svg+xml,%3Csvg%2F%3E"/>',
    );
    expect(published).not.toContain("/brand/icon.svg");

    const uploaded = publicViewer({
      resolveArtifact: () =>
        Promise.resolve({
          state: "ok",
          artifact: artifactRow({ agentId: null }),
        } satisfies SharedResolution),
    });
    const html = await (
      await appWith(uploaded, renderTokens, favicon).request("/a/slug-a")
    ).text();
    expect(html).toContain("/brand/icon.svg");
    expect(asked).toEqual(["o1/agent-1"]);
  });

  // TEST_SCENARIO: An artifact with its own icon shows that emoji in the tab, before its Agent's avatar, so the Agent's artifacts can be told apart; the avatar is not even looked up.
  it("shows the artifact's own icon before the Agent's avatar", async () => {
    const asked: string[] = [];
    const favicon: AgentFavicon = (agentId) => {
      asked.push(agentId);
      return Promise.resolve("data:image/svg+xml,avatar");
    };
    const withIcon = publicViewer({
      resolveArtifact: () =>
        Promise.resolve({
          state: "ok",
          artifact: artifactRow({ icon: "📊" }),
        } satisfies SharedResolution),
    });
    const html = await (
      await appWith(withIcon, renderTokens, favicon).request("/a/slug-a")
    ).text();
    expect(html).toContain(
      `<link rel="icon" href="${artifactIconDataUrl("📊")}"/>`,
    );
    expect(html).not.toContain("avatar");
    expect(html).not.toContain("/brand/icon.svg");
    expect(asked).toEqual([]);
  });

  /**
   * TEST_SCENARIO: A page can open an item named in the URL fragment, and only
   * the share page sees the fragment of a shared link. The frame starts loading
   * once, with the fragment. It follows a later fragment change by replacing its
   * own history entry, so Back moves the page and the frame together.
   */
  it("hands the share link's fragment to the frame and follows it", async () => {
    const html = await (
      await appWith(publicViewer()).request("/a/slug-a")
    ).text();
    const contentUrl = "https://content.example.com/a/slug-a?v=1";
    expect(html).toMatch(
      /<iframe [^>]*data-src="https:\/\/content\.example\.com\/a\/slug-a\?v=1"/,
    );
    expect(html).not.toMatch(/<iframe [^>]* src=/);
    const frame = {
      dataset: { src: contentUrl },
      src: "",
      contentWindow: { location: fakeLocation() },
    };
    const page = runPageScript(html, "hashchange", frame, "#C-35");
    expect(frame.src).toBe(`${contentUrl}#C-35`);
    page.location.hash = "#C-40";
    page.listeners.hashchange!();
    expect(frame.contentWindow.location.replaced).toBe(`${contentUrl}#C-40`);
    expect(frame.src).toBe(`${contentUrl}#C-35`);
  });

  /**
   * TEST_SCENARIO: A share link is a publishing surface, not a revision log.
   * Whatever version a visitor asks for, the page frames the current one and
   * offers no way back through the history, so content the owner removed in a
   * revision is gone from the link.
   */
  it("frames only the current version, whatever version the visitor asks for", async () => {
    const app = appWith(
      publicViewer({
        resolveArtifact: () =>
          Promise.resolve({
            state: "ok",
            artifact: artifactRow({ version: 3 }),
          } satisfies SharedResolution),
      }),
    );
    for (const path of ["/a/slug-a?v=1", "/a/slug-a?v=7", "/a/slug-a"]) {
      const html = await (await app.request(path)).text();
      expect(html).toContain('src="https://content.example.com/a/slug-a?v=3"');
      expect(html).toContain('href="/a/slug-a/raw?v=3&download=1"');
      expect(html).not.toContain("Older version");
      expect(html).not.toContain("?v=2");
    }
  });

  it("404s a private/unknown slug and 410s an expired one", async () => {
    const app = appWith(fakeViewer({}));
    expect((await app.request("/a/nope")).status).toBe(404);

    const expiredApp = appWith(
      fakeViewer({
        resolveArtifact: () =>
          Promise.resolve({ state: "expired", withinGrace: true }),
      }),
    );
    expect((await expiredApp.request("/a/slug-a")).status).toBe(410);
  });

  it("serves raw bytes as attachment except inline images", async () => {
    const app = appWith(publicViewer());
    const raw = await app.request("/a/slug-a/raw");
    expect(raw.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(raw.headers.get("Content-Disposition")).toContain("attachment");
    expect(await raw.text()).toContain("<h1>hello</h1>");

    const imageApp = appWith(
      fakeViewer({
        resolveArtifact: () =>
          Promise.resolve({
            state: "ok",
            artifact: artifactRow({ kind: "binary", contentType: "image/png" }),
          } satisfies SharedResolution),
        contentStream: () =>
          Promise.resolve({
            stream: new Blob([Buffer.from([0x89])]).stream(),
            contentType: "image/png",
            sizeBytes: 1,
          }),
      }),
    );
    const image = await imageApp.request("/a/slug-a/raw");
    expect(image.headers.get("Content-Type")).toBe("image/png");
    expect(image.headers.get("Content-Disposition")).toBeNull();
  });

  it("names a raw download with a Czech file name instead of 500ing", async () => {
    const app = appWith(
      publicViewer({
        resolveArtifact: () =>
          Promise.resolve({
            state: "ok",
            artifact: artifactRow({
              kind: "binary",
              fileName: "qa-qft weird ž.exe",
            }),
          } satisfies SharedResolution),
      }),
    );
    const raw = await app.request("/a/slug-a/raw?download=1");
    expect(raw.status).toBe(200);
    expect(raw.headers.get("Content-Disposition")).toContain(
      "filename*=UTF-8''qa-qft%20weird%20%C5%BE.exe",
    );
  });

  /**
   * TEST_SCENARIO: an agent's `curl --data-binary` upload stores a PNG as
   * `application/x-www-form-urlencoded`; the file name says what it is, so the
   * share page previews it instead of offering a dead download. A generic
   * name — HTML, SVG — stays an octet-stream attachment the CSP still sandboxes.
   */
  it("resolves a generic stored type from the file name, but never to active content", async () => {
    const genericStore = (row: ArtifactRow) =>
      fakeViewer({
        resolveArtifact: () =>
          Promise.resolve({
            state: "ok",
            artifact: row,
          } satisfies SharedResolution),
        contentStream: () =>
          Promise.resolve({
            stream: new Blob([Buffer.from([0x89])]).stream(),
            contentType: row.contentType,
            sizeBytes: 1,
          }),
      });

    const png = artifactRow({
      kind: "binary",
      fileName: "qa-qft-img.png",
      contentType: "application/x-www-form-urlencoded",
    });
    const pngRaw = await appWith(genericStore(png)).request("/a/slug-a/raw");
    expect(pngRaw.headers.get("Content-Type")).toBe("image/png");
    expect(pngRaw.headers.get("Content-Disposition")).toBeNull();
    const page = await contentAppWith(genericStore(png)).request("/a/slug-a");
    expect(await page.text()).toContain('<img src="/a/slug-a/raw?v=1"');

    for (const fileName of ["page.html", "logo.svg"]) {
      const raw = await appWith(
        genericStore(
          artifactRow({
            kind: "binary",
            fileName,
            contentType: "application/x-www-form-urlencoded",
          }),
        ),
      ).request("/a/slug-a/raw");
      expect(raw.status).toBe(200);
      expect(raw.headers.get("Content-Type")).toBe("application/octet-stream");
      expect(raw.headers.get("Content-Disposition")).toContain("attachment");
      expect(raw.headers.get("Content-Security-Policy")).toContain("sandbox");
    }
  });

  it("CSP-sandboxes raw responses so an inline SVG can't script the share origin", async () => {
    const app = appWith(
      fakeViewer({
        resolveArtifact: () =>
          Promise.resolve({
            state: "ok",
            artifact: artifactRow({
              kind: "binary",
              contentType: "image/svg+xml",
            }),
          } satisfies SharedResolution),
        contentStream: () =>
          Promise.resolve({
            stream: new Blob([
              Buffer.from("<svg><script>alert(1)</script></svg>"),
            ]).stream(),
            contentType: "image/svg+xml",
            sizeBytes: 37,
          }),
      }),
    );
    const raw = await app.request("/a/slug-a/raw");
    expect(raw.headers.get("Content-Disposition")).toBeNull();
    expect(raw.headers.get("Content-Security-Policy")).toContain("sandbox");
  });

  it("redirects everything that isn't a share route to the app origin", async () => {
    const app = appWith(fakeViewer({}));
    const res = await app.request("/anything/else");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("http://app.localhost");
  });

  it("tells search engines not to index any share-host response, errors included", async () => {
    const app = appWith(publicViewer());
    const folderApp = appWith(
      fakeViewer({
        resolveFolder: () =>
          Promise.resolve({
            state: "ok",
            folder: { name: "Reports" },
            artifacts: [],
          } as unknown as FolderResolution),
      }),
    );
    const responses = [
      await app.request("/a/slug-a"),
      await app.request("/a/slug-a/raw"),
      await folderApp.request("/f/folder-a"),
      await appWith(fakeViewer({})).request("/a/nope"),
      await appWith(fakeViewer({})).request("/f/nope"),
      await app.request("/anything/else"),
      await app.request("/a/slug-a/request", { method: "POST" }),
    ];
    expect(responses.map((r) => r.status)).toEqual([
      200, 200, 200, 404, 404, 302, 403,
    ]);
    for (const res of responses)
      expect(res.headers.get("X-Robots-Tag")).toBe(
        "noindex, nofollow, noarchive",
      );
    expect(await responses[0]!.text()).toContain(
      '<meta name="robots" content="noindex, nofollow"/>',
    );
  });

  it("disallows every crawler in robots.txt", async () => {
    const res = await appWith(fakeViewer({})).request("/robots.txt");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/plain");
    expect(res.headers.get("X-Robots-Tag")).toBe(
      "noindex, nofollow, noarchive",
    );
    expect(await res.text()).toBe("User-agent: *\nDisallow: /\n");
  });

  it("tells search engines not to index the sign-in routes", async () => {
    const routes = createShareAuthRoutes({
      auth: {
        beginLogin: () => Promise.resolve("https://idp.example.com/authorize"),
      } as unknown as ShareAuthService,
      brandName: "Platform",
      sessionCookie: shareSessionCookie("https://share.example.com"),
    });
    const res = await routes.request("/login?next=/a/slug-a");
    expect(res.status).toBe(302);
    expect(res.headers.get("X-Robots-Tag")).toBe(
      "noindex, nofollow, noarchive",
    );
  });
});

describe("content app", () => {
  it("serves the inner document with framing pinned to the share origin and no cookie", async () => {
    const app = contentAppWith(publicViewer());
    const res = await app.request("/a/slug-a");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("<h1>hello</h1><script>alert(1)</script>");
    expect(html).toContain('<base target="_blank">');
    expect(res.headers.get("Cross-Origin-Opener-Policy")).toBeNull();
    expect(res.headers.get("Content-Security-Policy")).toBe(
      "frame-ancestors https://share.example.com",
    );
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });

  /**
   * TEST_SCENARIO: The owner made an interactive page public. Anyone with the
   * link gets its snapshot, with the snapshot bridge: its buttons fail at once
   * with a notice and post nothing toward any agent.
   */
  it("renders a public interactive page as its snapshot", async () => {
    const app = contentAppWith(
      publicViewer({
        resolveArtifact: () =>
          Promise.resolve({
            state: "ok",
            artifact: artifactRow({ interactive: true }),
          } satisfies SharedResolution),
      }),
    );
    const html = await (await app.request("/a/slug-a?v=1")).text();
    expect(html).toContain(SNAPSHOT_BRIDGE_REFUSAL);
    expect(html).not.toContain(ARTIFACT_PROMPT_TYPE);
    expect(html).not.toContain(ARTIFACT_REQUEST_TYPE);
  });

  /**
   * TEST_SCENARIO: The owner shared an interactive page with named viewers.
   * The content host gives it the same bridge as the owner's preview, so its
   * buttons post prompts and requests to the share page, which relays them.
   */
  it("renders a restricted interactive page with the relaying bridge", async () => {
    const artifact = artifactRow({
      interactive: true,
      visibility: "restricted",
    });
    const app = contentAppWith(
      publicViewer({
        resolveArtifact: () =>
          Promise.resolve({
            state: "restricted",
            artifact,
          } satisfies SharedResolution),
      }),
    );
    const token = await renderTokens.mint({
      artifactId: artifact.id,
      version: 1,
    });
    const html = await (await app.request(`/a/slug-a?v=1&t=${token}`)).text();
    expect(html).toContain(ARTIFACT_PROMPT_TYPE);
    expect(html).toContain(ARTIFACT_REQUEST_TYPE);
    expect(html).not.toContain(SNAPSHOT_BRIDGE_REFUSAL);
  });

  it("renders a plain page without any bridge", async () => {
    const html = await (
      await contentAppWith(publicViewer()).request("/a/slug-a?v=1")
    ).text();
    expect(html).not.toContain("window.platform");
  });

  it("renders images through the relative raw URL on the same host", async () => {
    const app = contentAppWith(
      publicViewer({
        resolveArtifact: () =>
          Promise.resolve({
            state: "ok",
            artifact: artifactRow({ kind: "binary", contentType: "image/png" }),
          } satisfies SharedResolution),
      }),
    );
    const html = await (await app.request("/a/slug-a?v=1")).text();
    expect(html).toContain('<img src="/a/slug-a/raw?v=1"');
  });

  it("renders the download card instead of buffering oversized text", async () => {
    const big = 50 * 1024 * 1024;
    const app = contentAppWith(
      publicViewer({
        resolveArtifact: () =>
          Promise.resolve({
            state: "ok",
            artifact: artifactRow({ sizeBytes: big }),
          } satisfies SharedResolution),
        content: (_a, maxBytes) =>
          maxBytes !== undefined && big > maxBytes
            ? Promise.resolve(null)
            : Promise.reject(new Error("should have been size-capped")),
      }),
    );
    const res = await app.request("/a/slug-a");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Download");
    expect(html).not.toContain("<h1>hello</h1>");
  });

  it("serves raw bytes with a CSP sandbox and the share origin as the only framer", async () => {
    const app = contentAppWith(publicViewer());
    const raw = await app.request("/a/slug-a/raw");
    expect(raw.status).toBe(200);
    expect(raw.headers.get("Content-Disposition")).toContain("attachment");
    expect(raw.headers.get("Content-Security-Policy")).toBe(
      "sandbox; frame-ancestors https://share.example.com",
    );
  });

  /**
   * TEST_SCENARIO: The frame and its bytes are addressed by version so a
   * browser never reuses a stale copy, but only the current version answers. A
   * past version's address, whether pasted or left in an open page, is not
   * found and never falls through to other bytes.
   */
  it("answers 404 for a past version's document and bytes", async () => {
    const app = contentAppWith(
      publicViewer({
        resolveArtifact: () =>
          Promise.resolve({
            state: "ok",
            artifact: artifactRow({ version: 3 }),
          } satisfies SharedResolution),
      }),
    );
    for (const path of ["/a/slug-a?v=2", "/a/slug-a/raw?v=1"]) {
      const res = await app.request(path);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain("<h1>hello</h1>");
    }
    expect((await app.request("/a/slug-a?v=3")).status).toBe(200);
    expect((await app.request("/a/slug-a/raw?v=3")).status).toBe(200);
  });

  it("answers plain 404 text for a private slug and for every non-content path", async () => {
    const app = contentAppWith(fakeViewer({}));
    for (const path of ["/a/nope", "/f/anything", "/auth/login", "/"]) {
      const res = await app.request(path);
      expect(res.status).toBe(404);
      expect(res.headers.get("Location")).toBeNull();
      expect(res.headers.get("Content-Type")).toContain("text/plain");
    }
  });

  it("tells search engines not to index any content-host response, errors included", async () => {
    const app = contentAppWith(publicViewer());
    const responses = [
      await app.request("/a/slug-a?v=1"),
      await app.request("/a/slug-a/raw?v=1"),
      await app.request("/a/slug-a?v=2"),
      await contentAppWith(fakeViewer({})).request("/a/nope/raw"),
      await app.request("/f/anything"),
    ];
    expect(responses.map((r) => r.status)).toEqual([200, 200, 404, 404, 404]);
    for (const res of responses)
      expect(res.headers.get("X-Robots-Tag")).toBe(
        "noindex, nofollow, noarchive",
      );
  });

  it("disallows every crawler in robots.txt", async () => {
    const res = await contentAppWith(fakeViewer({})).request("/robots.txt");
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Robots-Tag")).toBe(
      "noindex, nofollow, noarchive",
    );
    expect(await res.text()).toBe("User-agent: *\nDisallow: /\n");
  });
});

describe("by-link host gate", () => {
  it.each([
    ["https://share.example.com", "https://share.example.com"],
    ["https://SHARE.example.com", "http://share.example.com:8080"],
  ])("rejects colliding hostnames %s and %s", (shareUrl, contentUrl) => {
    expect(() =>
      createByLinkHostGate([
        {
          share: { baseUrl: shareUrl, app: new Hono() },
          content: { baseUrl: contentUrl, app: new Hono() },
        },
      ]),
    ).toThrow("different hostnames");
  });

  function gatedApp() {
    const viewer = new Hono();
    viewer.get("/a/:slug", (c) => c.text("viewer"));
    const content = new Hono();
    content.get("/a/:slug", (c) => c.text("content"));
    const backViewer = new Hono();
    backViewer.get("/a/:slug", (c) => c.text("backchannel viewer"));
    const backContent = new Hono();
    backContent.get("/a/:slug", (c) => c.text("backchannel content"));
    const app = new Hono();
    app.use(
      "*",
      createByLinkHostGate([
        {
          share: { baseUrl: "https://share.example.com", app: viewer },
          content: {
            baseUrl: "https://content.example.com:4444",
            app: content,
          },
        },
        {
          share: { baseUrl: "http://share.localhost:4444", app: backViewer },
          content: {
            baseUrl: "http://content.localhost:4444",
            app: backContent,
          },
        },
      ]),
    );
    app.get("/api/secret", (c) => c.text("app-route"));
    return app;
  }

  it("dispatches content-host requests to the content app and nowhere else", async () => {
    const app = gatedApp();
    const res = await app.request("/a/slug", {
      headers: { host: "content.example.com" },
    });
    expect(await res.text()).toBe("content");
    const secret = await app.request("/api/secret", {
      headers: { host: "content.example.com" },
    });
    expect(await secret.text()).not.toBe("app-route");
  });

  it("dispatches share-host requests to the viewer — case- and port-insensitively", async () => {
    const app = gatedApp();
    for (const host of [
      "share.example.com",
      "SHARE.Example.com",
      "share.example.com:4444",
    ]) {
      const res = await app.request("/a/slug", { headers: { host } });
      expect(await res.text()).toBe("viewer");
    }
  });

  /**
   * TEST_SCENARIO: An install with a backchannel serves its share and content
   * hosts too, each on the apps built for that address set, so a page loaded
   * through the Environment Link frames content from the backchannel content
   * host and signs in there; a host name of one set never reaches the other's.
   */
  it("dispatches the backchannel share and content hosts to their own apps", async () => {
    const app = gatedApp();
    const share = await app.request("/a/slug", {
      headers: { host: "share.localhost:4444" },
    });
    expect(await share.text()).toBe("backchannel viewer");
    const content = await app.request("/a/slug", {
      headers: { host: "content.localhost:4444" },
    });
    expect(await content.text()).toBe("backchannel content");
    const publicShare = await app.request("/a/slug", {
      headers: { host: "share.example.com" },
    });
    expect(await publicShare.text()).toBe("viewer");
  });

  it("rejects a backchannel that reuses a public share or content host name", () => {
    expect(() =>
      createByLinkHostGate([
        {
          share: { baseUrl: "https://share.example.com", app: new Hono() },
          content: { baseUrl: "https://content.example.com", app: new Hono() },
        },
        {
          share: { baseUrl: "http://share.example.com:4444", app: new Hono() },
          content: { baseUrl: "http://content.localhost", app: new Hono() },
        },
      ]),
    ).toThrow("different hostnames");
  });

  it("share-host requests can never reach app routes", async () => {
    const app = gatedApp();
    const res = await app.request("/api/secret", {
      headers: { host: "share.example.com" },
    });
    expect(res.status).not.toBe(200);
    expect(await res.text()).not.toBe("app-route");
  });

  it("app-host requests fall through to app routes, never the viewer", async () => {
    const app = gatedApp();
    const secret = await app.request("/api/secret", {
      headers: { host: "app.example.com" },
    });
    expect(await secret.text()).toBe("app-route");
    const viewerPath = await app.request("/a/slug", {
      headers: { host: "app.example.com" },
    });
    expect(viewerPath.status).toBe(404);
  });

  it("a superstring or absent host never matches the share host", async () => {
    const app = gatedApp();
    const hostVariants: Array<Record<string, string>> = [
      { host: "share.example.com.evil.net" },
      { host: "xshare.example.com" },
      {},
    ];
    for (const headers of hostVariants) {
      const res = await app.request("/api/secret", { headers });
      expect(await res.text()).toBe("app-route");
    }
  });
});

/**
 * TEST_OVERVIEW: Restricted artifacts. The share host decides per request who
 * may view: no session sends the browser to sign in, a listed verified email or
 * the owner renders, everyone else gets the plain no-access page. The content
 * host has no cookie, so it serves a restricted document or its bytes only with
 * the short-lived render token the share host minted into the iframe src.
 */
describe("restricted artifacts on the share host", () => {
  const restricted = artifactRow({
    visibility: "restricted",
    owner: "owner-1",
  });
  const alice: ShareSession = {
    sub: "alice-sub",
    email: "Alice@Example.com",
    emailVerified: true,
    createdAt: 0,
  };
  sessions.set("sid-alice", alice);
  sessions.set("sid-owner", { ...alice, sub: "owner-1", email: null });
  sessions.set("sid-unverified", { ...alice, emailVerified: false });
  sessions.set("sid-bob", { ...alice, sub: "bob", email: "bob@example.com" });

  function restrictedViewer(viewers: string[]) {
    return fakeViewer({
      resolveArtifact: () =>
        Promise.resolve({
          state: "restricted",
          artifact: restricted,
        } satisfies SharedResolution),
      canView: (artifact, session) =>
        Promise.resolve(
          session.sub === artifact.owner ||
            (session.emailVerified &&
              session.email !== null &&
              viewers.includes(session.email.trim().toLowerCase()))
            ? "allow"
            : "deny",
        ),
    });
  }
  const withCookie = (id: string) => ({
    headers: { cookie: `__Host-share_session=${id}` },
  });

  /**
   * TEST_SCENARIO: A stranger with no share session must be sent to sign in and
   * come back to the same page afterwards, with the fragment of the link, which
   * only the browser sees. The raw download cannot run a page, so it answers a
   * plain 401.
   */
  it("sends an anonymous visitor to sign in and back", async () => {
    const app = appWith(restrictedViewer([]));
    const page = await app.request("/a/slug-a?v=1");
    expect(page.status).toBe(401);
    const signIn = runPageScript(
      await page.text(),
      "location.replace",
      { dataset: {}, src: "" },
      "#C-35",
    );
    expect(signIn.location.replaced).toBe(
      `/auth/login?next=${encodeURIComponent("/a/slug-a?v=1#C-35")}`,
    );
    expect(page.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await app.request("/a/slug-a/raw?v=1")).status).toBe(401);
  });

  /**
   * TEST_SCENARIO: Any host under the same parent domain, artifact code on the
   * content host included, can plant a cookie named share_session. Only the
   * __Host- cookie, which the browser accepts from the share host alone, may
   * sign the visitor in; a planted one is ignored, whoever's session it names.
   */
  it("ignores a share session cookie another host could have set", async () => {
    const app = appWith(restrictedViewer(["alice@example.com"]));
    const planted = { headers: { cookie: "share_session=sid-alice" } };
    const page = await app.request("/a/slug-a", planted);
    expect(page.status).toBe(401);
    expect(await page.text()).toContain(
      `/auth/login?next=${encodeURIComponent("/a/slug-a")}`,
    );
    expect((await app.request("/a/slug-a/raw", planted)).status).toBe(401);
  });

  /**
   * TEST_SCENARIO: A listed, verified viewer sees the page. The iframe src must
   * carry a render token the content host will accept, the view is counted, and
   * the raw bytes ride the cookie on this host.
   */
  it("renders for a listed viewer with a tokenised frame and counts the view", async () => {
    let views = 0;
    const app = appWith(
      fakeViewer({
        ...restrictedViewer(["alice@example.com"]),
        recordView: () => {
          views += 1;
        },
      }),
    );
    const res = await app.request("/a/slug-a", withCookie("sid-alice"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const html = await res.text();
    const src =
      /src="https:\/\/content\.example\.com\/a\/slug-a\?v=1&amp;t=([A-Za-z0-9_-]+)"/.exec(
        html,
      );
    expect(src).not.toBeNull();
    expect(views).toBe(1);

    const raw = await app.request("/a/slug-a/raw?v=1", withCookie("sid-alice"));
    expect(raw.status).toBe(200);
    expect(raw.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await raw.text()).toContain("<h1>hello</h1>");
  });

  /**
   * TEST_SCENARIO: The owner is always allowed, even with no email on the
   * account and no entry in the viewer list.
   */
  it("always renders for the owner", async () => {
    const app = appWith(restrictedViewer([]));
    expect(
      (await app.request("/a/slug-a", withCookie("sid-owner"))).status,
    ).toBe(200);
  });

  /**
   * TEST_SCENARIO: Anyone else who is signed in gets the plain no-access page:
   * their email so they know which account they used, a way to switch account,
   * and nothing about the artifact itself. An unverified email counts as unlisted.
   */
  it("shows the no-access page to unlisted and unverified viewers, naming nothing", async () => {
    const app = appWith(restrictedViewer(["alice@example.com"]));
    for (const sid of ["sid-bob", "sid-unverified"]) {
      const res = await app.request("/a/slug-a?v=1", withCookie(sid));
      expect(res.status).toBe(403);
      const html = await res.text();
      expect(html).toContain("You don't have access");
      expect(html).not.toContain("Weekly digest");
      expect(html).toContain('<form method="post" action="/auth/logout">');
      expect(html).toContain('name="next" value="/a/slug-a?v=1"');
    }
    const bob = await (
      await app.request("/a/slug-a", withCookie("sid-bob"))
    ).text();
    expect(bob).toContain("bob@example.com");
    expect(
      (await app.request("/a/slug-a/raw", withCookie("sid-bob"))).status,
    ).toBe(403);
  });

  /**
   * TEST_SCENARIO: Removing an email must take effect on the next request with
   * no cache in between, so the decision is asked again every time.
   */
  it("re-decides on every request", async () => {
    const viewers = ["alice@example.com"];
    const app = appWith(restrictedViewer(viewers));
    expect(
      (await app.request("/a/slug-a", withCookie("sid-alice"))).status,
    ).toBe(200);
    viewers.length = 0;
    expect(
      (await app.request("/a/slug-a", withCookie("sid-alice"))).status,
    ).toBe(403);
  });
});

describe("restricted artifacts on the content host", () => {
  const restricted = artifactRow({
    visibility: "restricted",
    kind: "binary",
    contentType: "image/png",
  });
  const viewer = fakeViewer({
    resolveArtifact: () =>
      Promise.resolve({
        state: "restricted",
        artifact: restricted,
      } satisfies SharedResolution),
    contentStream: () =>
      Promise.resolve({
        stream: new Blob([Buffer.from([0x89])]).stream(),
        contentType: "image/png",
        sizeBytes: 1,
      }),
  });

  /**
   * TEST_SCENARIO: The content host knows nothing about sessions. Without a
   * token it refuses with 401 and never redirects anywhere.
   */
  it("refuses a restricted document and its bytes without a token", async () => {
    const app = contentAppWith(viewer);
    for (const path of [
      "/a/slug-a?v=1",
      "/a/slug-a/raw?v=1",
      "/a/slug-a?v=1&t=short",
    ]) {
      const res = await app.request(path);
      expect(res.status).toBe(401);
      expect(res.headers.get("Location")).toBeNull();
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(res.headers.get("Set-Cookie")).toBeNull();
    }
  });

  /**
   * TEST_SCENARIO: A token minted by the share host opens the inner document,
   * and the document must pass the same token on to its own raw request so the
   * image inside the frame loads. The token is bound to one artifact and its
   * current version, and dies after 60 seconds.
   */
  it("serves with a valid token, threads it into the inner raw URL, and expires it", async () => {
    const app = contentAppWith(viewer);
    const token = await renderTokens.mint({
      artifactId: restricted.id,
      version: 1,
    });
    const res = await app.request(`/a/slug-a?v=1&t=${token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await res.text()).toContain(
      `<img src="/a/slug-a/raw?v=1&amp;t=${token}"`,
    );

    const raw = await app.request(`/a/slug-a/raw?v=1&t=${token}`);
    expect(raw.status).toBe(200);
    expect(raw.headers.get("Cache-Control")).toBe("private, no-store");

    const stale = await renderTokens.mint({
      artifactId: restricted.id,
      version: 2,
    });
    expect((await app.request(`/a/slug-a?v=1&t=${stale}`)).status).toBe(401);
    const other = await renderTokens.mint({ artifactId: "other", version: 1 });
    expect((await app.request(`/a/slug-a?v=1&t=${other}`)).status).toBe(401);

    clock += 61_000;
    expect((await app.request(`/a/slug-a?v=1&t=${token}`)).status).toBe(401);
  });
});

describe("interactive pages — the public snapshot and the live page", () => {
  const owner: ShareSession = {
    sub: "o1",
    email: "owner@example.com",
    emailVerified: true,
    createdAt: 0,
  };
  sessions.set("sid-page-owner", owner);
  const ownerCookie = {
    headers: { cookie: "__Host-share_session=sid-page-owner" },
  };
  const publicPage = () =>
    publicViewer({
      resolveArtifact: () =>
        Promise.resolve({
          state: "ok",
          artifact: artifactRow({ interactive: true }),
        } satisfies SharedResolution),
      canView: (artifact, session) =>
        Promise.resolve(session.sub === artifact.owner ? "allow" : "deny"),
    });
  const restrictedPage = () =>
    fakeViewer({
      resolveArtifact: () =>
        Promise.resolve({
          state: "restricted",
          artifact: artifactRow({
            interactive: true,
            visibility: "restricted",
          }),
        } satisfies SharedResolution),
      canView: (artifact, session) =>
        Promise.resolve(session.sub === artifact.owner ? "allow" : "deny"),
    });

  /**
   * TEST_SCENARIO: Anyone with the public link of an interactive page gets its
   * snapshot: the share page says it is a snapshot and when it was taken,
   * offers invited people to sign in for the live page, and carries no relay
   * token, so nothing from the page can reach the agent.
   */
  it("serves the snapshot with its notice to an anonymous visitor", async () => {
    const res = await appWith(publicPage(), renderTokens, undefined, {
      pageData: snapshotPageData(),
    }).request("/a/slug-a");
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("Snapshot · as of");
    expect(html).toContain("Invited? Sign in for the live page");
    expect(html).not.toContain("authorization");
  });

  /**
   * TEST_SCENARIO: The owner opens the public link while signed in on the
   * share host. They get the live page, and the header says so, says that
   * everyone else sees a snapshot, and links to the public view.
   */
  it("tells a signed-in owner they see the live page", async () => {
    const html = await (
      await appWith(publicPage(), renderTokens, undefined, {
        pageData: snapshotPageData(),
      }).request("/a/slug-a", ownerCookie)
    ).text();
    expect(html).toContain("Live page · signed in as owner@example.com");
    expect(html).toContain("View as the public");
    expect(html).toContain('action="/auth/logout"');
    const asPublic = await (
      await appWith(publicPage(), renderTokens, undefined, {
        pageData: snapshotPageData(),
      }).request("/a/slug-a?as=public", ownerCookie)
    ).text();
    expect(asPublic).toContain("Snapshot · as of");
  });

  /**
   * TEST_SCENARIO: The page's agent is disabled. The page is not live for
   * anyone, so even its owner, signed in on a restricted page, gets the
   * snapshot, and the notice says why.
   */
  it.each(["disabled", "deleted"] as const)(
    "serves the snapshot to everyone when the agent is %s",
    async (state) => {
      const html = await (
        await appWith(restrictedPage(), renderTokens, undefined, {
          pageData: snapshotPageData(),
          agentState: () => Promise.resolve(state),
        }).request("/a/slug-a", ownerCookie)
      ).text();
      expect(html).toContain(`not live · its agent is ${state}`);
      expect(html).not.toContain("Invited? Sign in");
      expect(html).not.toContain("authorization");
    },
  );

  it("renders the snapshot bridge on the content host when the agent is off", async () => {
    const token = await renderTokens.mint({ artifactId: "a1", version: 1 });
    const html = await (
      await contentAppWith(restrictedPage(), {
        agentState: () => Promise.resolve("disabled"),
      }).request(`/a/slug-a?v=1&t=${token}`)
    ).text();
    expect(html).toContain(SNAPSHOT_BRIDGE_REFUSAL);
    expect(html).not.toContain(ARTIFACT_REQUEST_TYPE);
  });

  /**
   * TEST_SCENARIO: The public snapshot reads each piece at its own address on
   * the content host. The piece never changes at that address, so browsers
   * may keep it forever; it is sandboxed like the raw bytes, so an SVG piece
   * cannot run as a page.
   */
  it("serves a snapshot piece at its address, cached for good and sandboxed", async () => {
    const app = contentAppWith(publicPage(), {
      pageData: snapshotPageData([{ name: "img/a.png", storageRef: "k1" }]),
    });
    const res = await app.request(
      "/a/slug-a/p/0123456789abcdef0123456789abcdef/img/a.png",
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(res.headers.get("Content-Security-Policy")).toMatch(/^sandbox;/);
    const html = await (await app.request("/a/slug-a?v=1")).text();
    expect(html).toContain("window.__platformSnapshotPieces");
    expect(html).toContain("/a/slug-a/p/");
  });

  it("serves no pieces of a page that is not shared", async () => {
    const res = await contentAppWith(fakeViewer({}), {
      pageData: snapshotPageData([{ name: "img/a.png", storageRef: "k1" }]),
    }).request("/a/slug-a/p/0123456789abcdef0123456789abcdef/img/a.png");
    expect(res.status).toBe(404);
  });
});

describe("sealed pages on a share link", () => {
  const SEALED_CONTENT_POLICY = `${sealPolicy({ self: true })}; frame-ancestors https://share.example.com`;
  const sealedFor =
    (...owners: string[]) =>
    (ownerSub: string) =>
      Promise.resolve(owners.includes(ownerSub));
  const interactivePublicPage = () =>
    publicViewer({
      resolveArtifact: () =>
        Promise.resolve({
          state: "ok",
          artifact: artifactRow({ interactive: true }),
        } satisfies SharedResolution),
    });

  /**
   * TEST_SCENARIO: The owner has sealed artifacts on. The content host sends
   * the artifact page with the seal policy, so the page loads nothing from
   * other sites and sends no request out, and only the share page may still
   * frame it.
   */
  it("sends the seal policy with the artifact page of an owner who has it on", async () => {
    const res = await contentAppWith(publicViewer(), {
      sealed: sealedFor("o1"),
    }).request("/a/slug-a?v=1");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Security-Policy")).toBe(
      SEALED_CONTENT_POLICY,
    );
  });

  /**
   * TEST_SCENARIO: The share page cannot read the artifact's own policy, and a
   * policy on the artifact page does not stop the page from sending its frame
   * to another address. The share page of a sealed artifact limits its frame
   * to the content host, which stops that.
   */
  it("limits the share page's frame to the content host", async () => {
    const res = await appWith(publicViewer(), renderTokens, undefined, {
      sealed: sealedFor("o1"),
    }).request("/a/slug-a");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Security-Policy")).toBe(
      "frame-ancestors 'self'; form-action 'self'; frame-src https://content.example.com",
    );
  });

  /**
   * TEST_SCENARIO: The flag is read from the artifact's owner, never from the
   * visitor. A visitor of a public link who is not signed in gets the sealed
   * page and the limited frame when the owner has the feature on, and the
   * pages of today when the owner has it off.
   */
  it("follows the owner's flag for a visitor who is not signed in", async () => {
    const asked: string[] = [];
    const ownerOn = (ownerSub: string) => {
      asked.push(ownerSub);
      return Promise.resolve(ownerSub === "o1");
    };
    const content = await contentAppWith(publicViewer(), {
      sealed: ownerOn,
    }).request("/a/slug-a?v=1");
    const share = await appWith(publicViewer(), renderTokens, undefined, {
      sealed: ownerOn,
    }).request("/a/slug-a");
    expect(asked).toEqual(["o1", "o1"]);
    expect(content.headers.get("Content-Security-Policy")).toBe(
      SEALED_CONTENT_POLICY,
    );
    expect(share.headers.get("Content-Security-Policy")).toContain(
      "frame-src https://content.example.com",
    );

    const otherOwner = publicViewer({
      resolveArtifact: () =>
        Promise.resolve({
          state: "ok",
          artifact: artifactRow({ owner: "o2" }),
        } satisfies SharedResolution),
    });
    const contentOff = await contentAppWith(otherOwner, {
      sealed: ownerOn,
    }).request("/a/slug-a?v=1");
    const shareOff = await appWith(otherOwner, renderTokens, undefined, {
      sealed: ownerOn,
    }).request("/a/slug-a");
    expect(contentOff.headers.get("Content-Security-Policy")).toBe(
      "frame-ancestors https://share.example.com",
    );
    expect(shareOff.headers.get("Content-Security-Policy")).toBe(
      "frame-ancestors 'self'; form-action 'self'",
    );
  });

  /**
   * TEST_SCENARIO: A public interactive page shows its snapshot, which reads
   * its page data from the content host. Sealed, both the snapshot and its
   * share page carry the seal, and the policy still lets the page read from
   * its own host.
   */
  it("seals a public snapshot and still lets it read its page data", async () => {
    const content = await contentAppWith(interactivePublicPage(), {
      sealed: sealedFor("o1"),
    }).request("/a/slug-a?v=1");
    expect(await content.text()).toContain(SNAPSHOT_BRIDGE_REFUSAL);
    expect(content.headers.get("Content-Security-Policy")).toBe(
      SEALED_CONTENT_POLICY,
    );
    expect(content.headers.get("Content-Security-Policy")).toContain(
      "connect-src 'self'",
    );
    const share = await appWith(
      interactivePublicPage(),
      renderTokens,
      undefined,
      { pageData: snapshotPageData(), sealed: sealedFor("o1") },
    ).request("/a/slug-a");
    expect(await share.text()).toContain("Snapshot · as of");
    expect(share.headers.get("Content-Security-Policy")).toContain(
      "frame-src https://content.example.com",
    );
  });

  it("seals an image artifact and still lets it show its bytes from the same host", async () => {
    const res = await contentAppWith(
      publicViewer({
        resolveArtifact: () =>
          Promise.resolve({
            state: "ok",
            artifact: artifactRow({ kind: "binary", contentType: "image/png" }),
          } satisfies SharedResolution),
      }),
      { sealed: sealedFor("o1") },
    ).request("/a/slug-a?v=1");
    expect(await res.text()).toContain('<img src="/a/slug-a/raw?v=1"');
    expect(res.headers.get("Content-Security-Policy")).toBe(
      SEALED_CONTENT_POLICY,
    );
    expect(res.headers.get("Content-Security-Policy")).toContain(
      "img-src data: blob: 'self'",
    );
  });

  /**
   * TEST_SCENARIO: The raw bytes and the snapshot pieces already run
   * sandboxed and never as a page of the artifact, so sealing leaves their
   * policy as it is on both hosts.
   */
  it("leaves the raw bytes and the snapshot pieces as they are", async () => {
    const content = contentAppWith(interactivePublicPage(), {
      pageData: snapshotPageData([{ name: "img/a.png", storageRef: "k1" }]),
      sealed: sealedFor("o1"),
    });
    const raw = await content.request("/a/slug-a/raw");
    expect(raw.headers.get("Content-Security-Policy")).toBe(
      "sandbox; frame-ancestors https://share.example.com",
    );
    const piece = await content.request(
      "/a/slug-a/p/0123456789abcdef0123456789abcdef/img/a.png",
    );
    expect(piece.headers.get("Content-Security-Policy")).toBe(
      "sandbox; frame-ancestors https://share.example.com",
    );
    const shareRaw = await appWith(publicViewer(), renderTokens, undefined, {
      sealed: sealedFor("o1"),
    }).request("/a/slug-a/raw");
    expect(shareRaw.headers.get("Content-Security-Policy")).toBe(
      "sandbox; frame-ancestors 'self'; form-action 'self'",
    );
  });
});

function shareNotice() {
  const notice = { hidden: true };
  const page = {};
  const frame = { contentWindow: page };
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  const window = {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      (listeners[type] ??= []).push(listener);
    },
  };
  const document = {
    getElementById: () => notice,
    querySelector: () => frame,
  };
  runInNewContext(SHARE_BLOCKED_NOTICE_BODY, { window, document });
  const fire = (type: string, event: unknown) => {
    for (const listener of listeners[type] ?? []) listener(event);
  };
  return { notice, page, fire };
}

describe("the blocked notice on a share link", () => {
  const sealedFor =
    (...owners: string[]) =>
    (ownerSub: string) =>
      Promise.resolve(owners.includes(ownerSub));

  // TEST_SCENARIO: the share page of a sealed artifact holds the viewer's line in its banner, hidden until the page reports a block; the banner is the share page's own, so the artifact cannot cover or remove it.
  it("holds the hidden line in the banner of a sealed artifact's share page", async () => {
    const html = await (
      await appWith(publicViewer(), renderTokens, undefined, {
        sealed: sealedFor("o1"),
      }).request("/a/slug-a")
    ).text();
    expect(html).toContain(
      `<span id="blocked-notice" class="blocked" role="status" hidden>${SHARE_BLOCKED_NOTICE}</span>`,
    );
    expect(html).toContain(SHARE_BLOCKED_NOTICE_BODY);
    expect(html.indexOf("blocked-notice")).toBeLessThan(
      html.indexOf("<iframe"),
    );
  });

  // TEST_SCENARIO: with the owner's feature off, neither the share page nor the artifact page has a reporter or a line.
  it("has no line and no reporter when the owner has the feature off", async () => {
    const share = await (
      await appWith(publicViewer(), renderTokens).request("/a/slug-a")
    ).text();
    const content = await (
      await contentAppWith(publicViewer()).request("/a/slug-a?v=1")
    ).text();
    expect(share).not.toContain("blocked-notice");
    expect(share).not.toContain(ARTIFACT_BLOCKED_TYPE);
    expect(content).not.toContain(ARTIFACT_BLOCKED_TYPE);
  });

  // TEST_SCENARIO: a blocked image or request fires in the artifact's own document on the content host, so the sealed artifact page and the sealed snapshot both carry the reporter.
  it("puts the reporter in the sealed artifact page and the sealed snapshot", async () => {
    const page = await (
      await contentAppWith(publicViewer(), {
        sealed: sealedFor("o1"),
      }).request("/a/slug-a?v=1")
    ).text();
    expect(page).toContain(ARTIFACT_BLOCK_REPORTER);
    const snapshot = await (
      await contentAppWith(
        publicViewer({
          resolveArtifact: () =>
            Promise.resolve({
              state: "ok",
              artifact: artifactRow({ interactive: true }),
            } satisfies SharedResolution),
        }),
        { sealed: sealedFor("o1") },
      ).request("/a/slug-a?v=1")
    ).text();
    expect(snapshot).toContain(SNAPSHOT_BRIDGE_REFUSAL);
    expect(snapshot).toContain(ARTIFACT_BLOCK_REPORTER);
  });

  // TEST_SCENARIO: a blocked attempt to leave fires in the share page itself, and a blocked image fires in the artifact, which reports it; either one shows the line.
  it("shows the line on its own block or on a report from its frame", () => {
    const own = shareNotice();
    own.fire("securitypolicyviolation", {});
    expect(own.notice.hidden).toBe(false);

    const framed = shareNotice();
    framed.fire("message", {
      source: framed.page,
      data: { type: ARTIFACT_BLOCKED_TYPE },
    });
    expect(framed.notice.hidden).toBe(false);
  });

  // TEST_SCENARIO: only the share page's own frame may show the line; a message from any other window, or another message from the frame, leaves it hidden.
  it("ignores other windows and other messages", () => {
    const { notice, page, fire } = shareNotice();
    fire("message", { source: {}, data: { type: ARTIFACT_BLOCKED_TYPE } });
    fire("message", { source: null, data: { type: ARTIFACT_BLOCKED_TYPE } });
    fire("message", { source: page, data: { type: "artifact.size" } });
    fire("message", { source: page, data: null });
    expect(notice.hidden).toBe(true);
  });
});
