import { Hono, type Context } from "hono";
import { match } from "ts-pattern";

import type { ArtifactKind } from "api-server-api";
import { STATIC_FRAME_SANDBOX, staticPolicy } from "api-server-api/static-page";
import { effectiveContentType } from "../domain/artifact-kind.js";
import type { RenderTokenService } from "../services/grant-token-service.js";
import type { PageDataReader } from "../services/page-data-service.js";
import {
  snapshotPieceAddresses,
  type PageAgentState,
} from "../domain/page-data.js";
import type { ArtifactRow } from "../infrastructure/artifact-library-repository.js";
import type {
  SharedResolution,
  ShareViewerService,
} from "../services/share-viewer-service.js";
import {
  allowed,
  denied,
  isRestricted,
  namesCurrentVersion,
  parseVersion,
  PRIVATE_NO_STORE,
  type Authorized,
} from "./authorize.js";
import { createRawHandler, RAW_ROUTE } from "./raw-handler.js";
import { robotsTxt, ROBOTS_TXT_ROUTE, X_ROBOTS_TAG } from "./robots.js";
import { sealPolicy } from "../domain/page-seal.js";
import type { StaticPages } from "../domain/static-pages.js";
import {
  renderDownloadInner,
  renderImageInner,
  renderTextKindInner,
} from "./renderer.js";

const RENDER_MAX_BYTES = 10 * 1024 * 1024;

export interface ContentAppDeps {
  viewer: ShareViewerService;
  renderTokens: Pick<RenderTokenService, "verify">;
  pageData: Pick<
    PageDataReader,
    "snapshot" | "snapshotNow" | "snapshotPieceBytes"
  >;
  agentState: (agentId: string) => Promise<PageAgentState>;
  shareBaseUrl: string;
  sealed: (ownerSub: string) => Promise<boolean>;
  staticPages: Pick<StaticPages, "render">;
}

type ContentEnv = {
  Variables: {
    sealed: boolean;
    staticPage: boolean;
    ownImages: boolean;
    downloads: boolean;
  };
};

export function createContentApp(deps: ContentAppDeps): Hono<ContentEnv> {
  const { viewer, renderTokens } = deps;
  const shareOrigin = new URL(deps.shareBaseUrl).origin;
  const app = new Hono<ContentEnv>();

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Robots-Tag", X_ROBOTS_TAG);
    if (c.get("staticPage")) {
      const sandbox = c.req.path.endsWith("/raw")
        ? "sandbox"
        : `sandbox ${STATIC_FRAME_SANDBOX}${c.get("downloads") ? " allow-downloads" : ""}`;
      c.header(
        "Content-Security-Policy",
        `${sandbox}; ${staticPolicy({ ownImages: c.get("ownImages") })}; frame-ancestors ${shareOrigin}`,
      );
      return;
    }
    c.header(
      "Content-Security-Policy",
      c.req.path.endsWith("/raw") || /^\/a\/[^/]+\/p\//.test(c.req.path)
        ? `sandbox; frame-ancestors ${shareOrigin}`
        : c.get("sealed")
          ? `${sealPolicy({ self: true })}; frame-ancestors ${shareOrigin}`
          : `frame-ancestors ${shareOrigin}`,
    );
  });

  async function authorize(
    c: Context,
    resolution: SharedResolution,
  ): Promise<Authorized> {
    return match(resolution)
      .with({ state: "not-found" }, () => denied(c.text("not found", 404)))
      .with({ state: "expired" }, () => denied(c.text("not found", 410)))
      .with({ state: "ok" }, (r) => allowed(r.artifact))
      .with({ state: "restricted" }, async (r) => {
        c.header("Cache-Control", PRIVATE_NO_STORE);
        const valid = await renderTokens.verify(c.req.query("t"), {
          artifactId: r.artifact.id,
          version: r.artifact.version,
        });
        return valid
          ? allowed(r.artifact)
          : denied(c.text("unauthorized", 401));
      })
      .exhaustive();
  }

  async function renderSnapshot(
    c: Context,
    artifact: ArtifactRow,
    sealed: boolean,
  ) {
    c.header("Cache-Control", PRIVATE_NO_STORE);
    const snapshot =
      (await deps.pageData.snapshot(artifact)) ??
      (await deps.pageData.snapshotNow(artifact));
    if (!snapshot) return c.text("not found", 404);
    const asked = parseVersion(c.req.query("v"));
    if (asked !== undefined && asked !== snapshot.version)
      return c.text("not found", 404);
    const blob = await viewer.content(
      {
        ...artifact,
        storageRef: snapshot.storageRef,
        version: snapshot.version,
      },
      RENDER_MAX_BYTES,
    );
    if (!blob) return c.text("not found", 404);
    return c.html(
      renderTextKindInner("html", blob.content.toString("utf8"), {
        title: artifact.title,
        icon: artifact.icon,
        fileName: artifact.fileName,
        bridge: "snapshot",
        sealed,
        ...(isRestricted(artifact)
          ? {}
          : {
              snapshotPieces: snapshotPieceAddresses(
                artifact.slug,
                snapshot.pieces,
              ),
            }),
      }),
    );
  }

  async function holdsLiveToken(c: Context, artifact: ArtifactRow) {
    return renderTokens.verify(c.req.query("t"), {
      artifactId: artifact.id,
      version: artifact.version,
    });
  }

  app.get("/a/:slug", async (c) => {
    const slug = c.req.param("slug");
    const authorized = await authorize(c, await viewer.resolveArtifact(slug));
    if (!authorized.ok) return authorized.response;

    const artifact = authorized.artifact;
    const staticPage = artifact.agentRestricted;
    const sealed = !staticPage && (await deps.sealed(artifact.owner));
    c.set("sealed", sealed);
    c.set("staticPage", staticPage);
    if (!staticPage && artifact.interactive && artifact.kind === "html") {
      const agentLive =
        artifact.agentId !== null &&
        (await deps.agentState(artifact.agentId)) === "live";
      const liveViewer =
        isRestricted(artifact) || (await holdsLiveToken(c, artifact));
      if (!agentLive || !liveViewer) return renderSnapshot(c, artifact, sealed);
    }
    if (!namesCurrentVersion(artifact, c.req.query("v")))
      return c.text("not found", 404);

    const kind = artifact.kind as ArtifactKind;
    const token = c.req.query("t");
    const rawUrl =
      `/a/${slug}/raw?v=${artifact.version}` +
      (isRestricted(artifact) && token !== undefined
        ? `&t=${encodeURIComponent(token)}`
        : "");
    /* UNIT_BOUNDARY_DESCRIPTION: the platform's own page with the download button. Only this page may start a download from inside the static frame: a page an Agent wrote never may. */
    const downloadInner = () => {
      c.set("downloads", true);
      return renderDownloadInner({
        title: artifact.title,
        fileName: artifact.fileName,
        sizeBytes: artifact.sizeBytes,
        rawUrl: `${rawUrl}&download=1`,
      });
    };
    if (kind !== "binary") {
      const blob = await viewer.content(artifact, RENDER_MAX_BYTES);
      if (staticPage) {
        const page = blob
          ? await deps.staticPages.render(kind, blob.content.toString("utf8"), {
              title: artifact.title,
              fileName: artifact.fileName,
            })
          : null;
        return c.html(page ?? downloadInner());
      }
      return c.html(
        blob
          ? renderTextKindInner(kind, blob.content.toString("utf8"), {
              title: artifact.title,
              icon: artifact.icon,
              fileName: artifact.fileName,
              sealed,
              ...(artifact.interactive ? { bridge: "owner" as const } : {}),
            })
          : downloadInner(),
      );
    }
    if (
      effectiveContentType(artifact.fileName, artifact.contentType).startsWith(
        "image/",
      )
    ) {
      c.set("ownImages", true);
      return c.html(renderImageInner(rawUrl, artifact.title, staticPage));
    }
    return c.html(downloadInner());
  });

  app.get("/a/:slug/p/:addressId/*", async (c) => {
    const resolution = await viewer.resolveArtifact(c.req.param("slug"));
    if (
      resolution.state !== "ok" ||
      !resolution.artifact.interactive ||
      resolution.artifact.kind !== "html"
    )
      return c.text("not found", 404);
    const snapshot = await deps.pageData.snapshot(resolution.artifact);
    const piece = snapshot
      ? await deps.pageData.snapshotPieceBytes(
          snapshot,
          c.req.param("addressId"),
        )
      : null;
    if (!piece) return c.text("not found", 404);
    return c.body(new Uint8Array(piece.content), 200, {
      "Content-Type": piece.contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
    });
  });

  app.get(ROBOTS_TXT_ROUTE, robotsTxt);

  app.get(RAW_ROUTE, createRawHandler(viewer, authorize));

  app.notFound((c) => c.text("not found", 404));

  return app;
}
