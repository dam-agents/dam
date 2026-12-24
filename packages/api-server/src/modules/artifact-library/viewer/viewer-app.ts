import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { match } from "ts-pattern";

import { artifactApiRequestInputSchema } from "agent-runtime-api";
import { staticPolicy } from "api-server-api/static-page";
import {
  artifactIconDataUrl,
  pageDataNameSchema,
  pageDataPrefixSchema,
  type ArtifactKind,
} from "api-server-api";
import { z } from "zod";
import type {
  ShareSession,
  ShareSessionCookie,
} from "../domain/share-session.js";
import type { RelayCaller } from "../domain/share-grant.js";
import {
  shareCaller,
  viewerPromptInputSchema,
} from "../domain/viewer-bridge.js";
import type {
  ShareBridgeService,
  ViewerCallKind,
} from "../services/share-bridge-service.js";
import type { ArtifactRow } from "../infrastructure/artifact-library-repository.js";
import type {
  RelayTokenService,
  RenderTokenService,
} from "../services/grant-token-service.js";
import type { PageDataReader } from "../services/page-data-service.js";
import type { PageAgentState } from "../domain/page-data.js";
import type { ShareAuthService } from "../services/share-auth-service.js";
import type {
  SharedResolution,
  ShareViewerService,
} from "../services/share-viewer-service.js";
import {
  allowed,
  denied,
  isRestricted,
  PRIVATE_NO_STORE,
  type Authorized,
} from "./authorize.js";
import { createRawHandler, RAW_ROUTE } from "./raw-handler.js";
import { robotsTxt, ROBOTS_TXT_ROUTE, X_ROBOTS_TAG } from "./robots.js";
import {
  renderExpired,
  renderFolderPage,
  renderNoAccess,
  renderNotFound,
  renderSignInRedirect,
  renderWrapper,
} from "./renderer.js";
import {
  loginPath,
  readShareSignIn,
  type ShareSignIn,
} from "./share-auth-routes.js";
import type { AgentFavicon } from "../infrastructure/agent-favicon.js";

export interface ShareViewerAppDeps {
  viewer: ShareViewerService;
  auth: Pick<ShareAuthService, "getSession">;
  sessionCookie: ShareSessionCookie;
  renderTokens: Pick<RenderTokenService, "mint">;
  relayTokens: RelayTokenService;
  brandName: string;
  uiBaseUrl: string;
  contentBaseUrl: string;
  shareBaseUrl: string;
  bridge: ShareBridgeService;
  pageData: PageDataReader;
  agentState: (agentId: string) => Promise<PageAgentState>;
  agentFavicon: AgentFavicon;
  sealed: (ownerSub: string) => Promise<boolean>;
}

type ShareViewerEnv = {
  Variables: { sealed: boolean; staticPage: boolean };
};

const pageDataReadSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("get"), name: pageDataNameSchema }),
  z.object({ op: z.literal("list"), prefix: pageDataPrefixSchema.default("") }),
]);

function isInteractivePage(artifact: ArtifactRow): boolean {
  return artifact.interactive && artifact.kind === "html";
}

function isPublicPage(artifact: ArtifactRow): boolean {
  return (
    artifact.interactive &&
    artifact.kind === "html" &&
    artifact.visibility === "public"
  );
}

type Surface = "page" | "raw";

const BRIDGE_BODY_MAX_BYTES = 2 * 1024 * 1024;
const NOT_ALLOWED = { ok: false, reason: "not-allowed" } as const;

function bearerToken(header: string | undefined): string | undefined {
  const match = header?.match(/^Bearer ([^\s]+)$/);
  return match?.[1];
}

function relayCaller(artifact: ArtifactRow, signIn: ShareSignIn): RelayCaller {
  return {
    artifactId: artifact.id,
    version: artifact.version,
    viewerSub: signIn.session.sub,
    shareSessionId: signIn.id,
  };
}

export function createShareViewerApp(
  deps: ShareViewerAppDeps,
): Hono<ShareViewerEnv> {
  const { viewer, auth, renderTokens, relayTokens } = deps;
  const contentBase = deps.contentBaseUrl.replace(/\/+$/, "");
  const contentOrigin = new URL(deps.contentBaseUrl).origin;
  const shareOrigin = new URL(deps.shareBaseUrl).origin;
  const app = new Hono<ShareViewerEnv>();

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Robots-Tag", X_ROBOTS_TAG);
    c.header(
      "Content-Security-Policy",
      c.req.path.endsWith("/raw")
        ? c.get("staticPage")
          ? `sandbox; ${staticPolicy()}; frame-ancestors 'self'`
          : "sandbox; frame-ancestors 'self'; form-action 'self'"
        : c.get("sealed") || c.get("staticPage")
          ? `frame-ancestors 'self'; form-action 'self'; frame-src ${contentOrigin}`
          : "frame-ancestors 'self'; form-action 'self'",
    );
  });

  function currentPath(c: Context): string {
    const url = new URL(c.req.url);
    return `${url.pathname}${url.search}`;
  }

  function authorize(surface: Surface) {
    return async (
      c: Context,
      resolution: SharedResolution,
    ): Promise<Authorized> =>
      match(resolution)
        .with({ state: "not-found" }, () =>
          denied(
            surface === "page"
              ? c.html(renderNotFound(), 404)
              : c.text("not found", 404),
          ),
        )
        .with({ state: "expired" }, (r) =>
          denied(
            surface === "page"
              ? c.html(renderExpired({ withinGrace: r.withinGrace }), 410)
              : c.text("not found", 410),
          ),
        )
        .with({ state: "ok" }, (r) => allowed(r.artifact))
        .with({ state: "restricted" }, async (r) => {
          c.header("Cache-Control", PRIVATE_NO_STORE);
          const signIn = await readShareSignIn(c, auth, deps.sessionCookie);
          if (!signIn) {
            return denied(
              surface === "page"
                ? c.html(renderSignInRedirect(loginPath(currentPath(c))), 401)
                : c.text("unauthorized", 401),
            );
          }
          if ((await viewer.canView(r.artifact, signIn.session)) === "deny") {
            return denied(
              surface === "page"
                ? c.html(
                    renderNoAccess({
                      email: signIn.session.email,
                      emailVerified: signIn.session.emailVerified,
                      brandName: deps.brandName,
                      next: currentPath(c),
                    }),
                    403,
                  )
                : c.text("forbidden", 403),
            );
          }
          return allowed(r.artifact, signIn);
        })
        .exhaustive();
  }

  const authorizePage = authorize("page");

  async function bridgeCaller(
    c: Context,
    kind: ViewerCallKind,
  ): Promise<
    | { ok: true; artifact: ArtifactRow; session: ShareSession }
    | { ok: false; response: Response }
  > {
    c.header("Cache-Control", PRIVATE_NO_STORE);
    if (c.req.header("origin") !== shareOrigin)
      return { ok: false, response: c.json(NOT_ALLOWED, 403) };
    const resolution = await viewer.resolveArtifact(c.req.param("slug") ?? "");
    const liveCapable =
      resolution.state === "restricted" ||
      (resolution.state === "ok" && isPublicPage(resolution.artifact));
    if (!liveCapable) return { ok: false, response: c.json(NOT_ALLOWED, 404) };
    const signIn = await readShareSignIn(c, auth, deps.sessionCookie);
    if (!signIn) return { ok: false, response: c.json(NOT_ALLOWED, 401) };
    const { artifact } = resolution;
    const { session } = signIn;
    const relayed = await relayTokens.verify(
      bearerToken(c.req.header("authorization")),
      relayCaller(artifact, signIn),
    );
    if (!relayed) {
      deps.bridge.refuse(artifact, session, kind, "no-relay-token");
      return { ok: false, response: c.json(NOT_ALLOWED, 403) };
    }
    if ((await viewer.canView(artifact, session)) === "deny") {
      deps.bridge.refuse(artifact, session, kind, "not-a-viewer");
      return { ok: false, response: c.json(NOT_ALLOWED, 403) };
    }
    return { ok: true, artifact, session };
  }

  async function bridgeBody(c: Context): Promise<unknown> {
    return c.req.json().catch(() => null);
  }

  const bridgeBodyLimit = bodyLimit({
    maxSize: BRIDGE_BODY_MAX_BYTES,
    onError: (c) => c.json({ ok: false, reason: "invalid-request" }, 413),
  });

  app.post("/a/:slug/request", bridgeBodyLimit, async (c) => {
    const caller = await bridgeCaller(c, "request");
    if (!caller.ok) return caller.response;
    const input = artifactApiRequestInputSchema.safeParse(await bridgeBody(c));
    if (!input.success)
      return c.json({ ok: false, reason: "invalid-request" }, 400);
    return c.json(
      await deps.bridge.request(caller.artifact, caller.session, input.data),
    );
  });

  app.post("/a/:slug/prompt", bridgeBodyLimit, async (c) => {
    const caller = await bridgeCaller(c, "prompt");
    if (!caller.ok) return caller.response;
    const input = viewerPromptInputSchema.safeParse(await bridgeBody(c));
    if (!input.success)
      return c.json({ ok: false, reason: "invalid-request" }, 400);
    return c.json(
      await deps.bridge.prompt(
        caller.artifact,
        caller.session,
        input.data.prompt,
        input.data.conversation,
      ),
    );
  });

  app.post("/a/:slug/data", bridgeBodyLimit, async (c) => {
    const caller = await bridgeCaller(c, "data");
    if (!caller.ok) return caller.response;
    const input = pageDataReadSchema.safeParse(await bridgeBody(c));
    if (!input.success)
      return c.json({ ok: false, reason: "not-allowed" }, 400);
    return c.json(
      input.data.op === "get"
        ? await deps.pageData.read(caller.artifact, input.data.name)
        : await deps.pageData.listNames(caller.artifact, input.data.prefix),
    );
  });

  app.post("/a/:slug/snapshot-data", bridgeBodyLimit, async (c) => {
    c.header("Cache-Control", PRIVATE_NO_STORE);
    if (c.req.header("origin") !== shareOrigin) return c.json(NOT_ALLOWED, 403);
    const resolution = await viewer.resolveArtifact(c.req.param("slug") ?? "");
    if (resolution.state === "restricted") {
      const signIn = await readShareSignIn(c, auth, deps.sessionCookie);
      if (
        !isInteractivePage(resolution.artifact) ||
        !signIn ||
        (await viewer.canView(resolution.artifact, signIn.session)) === "deny"
      )
        return c.json(NOT_ALLOWED, 403);
    } else if (resolution.state !== "ok" || !isPublicPage(resolution.artifact))
      return c.json(NOT_ALLOWED, 404);
    const input = pageDataReadSchema.safeParse(await bridgeBody(c));
    if (!input.success)
      return c.json({ ok: false, reason: "not-allowed" }, 400);
    const snapshot = await deps.pageData.snapshot(resolution.artifact);
    if (!snapshot) return c.json({ ok: false, reason: "unavailable" });
    return c.json(
      input.data.op === "get"
        ? await deps.pageData.readSnapshotPiece(snapshot, input.data.name)
        : deps.pageData.listSnapshotNames(snapshot, input.data.prefix),
    );
  });

  async function pageAgentState(
    artifact: ArtifactRow,
  ): Promise<PageAgentState> {
    return artifact.agentId ? deps.agentState(artifact.agentId) : "deleted";
  }

  async function renderSnapshotWrapper(
    c: Context<ShareViewerEnv>,
    artifact: ArtifactRow,
    view: { agent: PageAgentState; offerSignIn: boolean },
  ) {
    c.header("Cache-Control", PRIVATE_NO_STORE);
    const slug = artifact.slug;
    const snapshot =
      (await deps.pageData.snapshot(artifact)) ??
      (await deps.pageData.snapshotNow(artifact));
    if (!snapshot) return c.html(renderNotFound(), 404);
    const contentUrl = new URL(`${contentBase}/a/${encodeURIComponent(slug)}`);
    contentUrl.searchParams.set("v", String(snapshot.version));
    if (isRestricted(artifact))
      contentUrl.searchParams.set(
        "t",
        await renderTokens.mint({
          artifactId: artifact.id,
          version: artifact.version,
        }),
      );
    const iconHref =
      (artifact.icon ? artifactIconDataUrl(artifact.icon) : null) ??
      (artifact.agentId
        ? await deps.agentFavicon(artifact.agentId, artifact.owner)
        : null);
    const sealed = await deps.sealed(artifact.owner);
    c.set("sealed", sealed);
    viewer.recordView(artifact);
    return c.html(
      renderWrapper({
        title: artifact.title,
        iconHref,
        brandName: deps.brandName,
        contentUrl: contentUrl.href,
        slug,
        version: snapshot.version,
        downloadName: artifact.fileName,
        sealed,
        staticPage: false,
        snapshot: {
          takenAt: snapshot.takenAt,
          signInHref:
            view.offerSignIn && view.agent === "live"
              ? loginPath(`/a/${encodeURIComponent(slug)}`)
              : null,
          agent: view.agent,
        },
      }),
    );
  }

  async function invitedSignIn(
    c: Context,
    artifact: ArtifactRow,
  ): Promise<ShareSignIn | undefined> {
    const signIn = await readShareSignIn(c, auth, deps.sessionCookie);
    if (!signIn) return undefined;
    return (await viewer.canView(artifact, signIn.session)) === "allow"
      ? signIn
      : undefined;
  }

  app.get("/a/:slug", async (c) => {
    const slug = c.req.param("slug");
    const resolution = await viewer.resolveArtifact(slug);
    let authorized: Authorized;
    if (resolution.state === "ok" && isPublicPage(resolution.artifact)) {
      const agent = await pageAgentState(resolution.artifact);
      if (c.req.query("as") === "public")
        return renderSnapshotWrapper(c, resolution.artifact, {
          agent,
          offerSignIn: true,
        });
      const invited = await invitedSignIn(c, resolution.artifact);
      if (!invited || agent !== "live")
        return renderSnapshotWrapper(c, resolution.artifact, {
          agent,
          offerSignIn: !invited,
        });
      authorized = allowed(resolution.artifact, invited);
    } else {
      authorized = await authorizePage(c, resolution);
      if (authorized.ok && isInteractivePage(authorized.artifact)) {
        const agent = await pageAgentState(authorized.artifact);
        if (agent !== "live")
          return renderSnapshotWrapper(c, authorized.artifact, {
            agent,
            offerSignIn: false,
          });
      }
    }
    if (!authorized.ok) return authorized.response;

    const artifact = authorized.artifact;
    const version = artifact.version;
    const invited = isPublicPage(artifact) && authorized.signIn !== undefined;

    const contentUrl = new URL(`${contentBase}/a/${encodeURIComponent(slug)}`);
    contentUrl.searchParams.set("v", String(version));
    if (isRestricted(artifact) || invited) {
      c.header("Cache-Control", PRIVATE_NO_STORE);
      contentUrl.searchParams.set(
        "t",
        await renderTokens.mint({ artifactId: artifact.id, version }),
      );
    }

    const relay =
      artifact.interactive &&
      (isRestricted(artifact) || invited) &&
      authorized.signIn
        ? {
            token: await relayTokens.mint(
              relayCaller(artifact, authorized.signIn),
            ),
            caller: shareCaller(artifact, authorized.signIn.session),
          }
        : undefined;

    const iconHref =
      (artifact.icon ? artifactIconDataUrl(artifact.icon) : null) ??
      (artifact.agentId
        ? await deps.agentFavicon(artifact.agentId, artifact.owner)
        : null);

    const staticPage = artifact.agentRestricted;
    const sealed = !staticPage && (await deps.sealed(artifact.owner));
    c.set("sealed", sealed);
    c.set("staticPage", staticPage);
    viewer.recordView(artifact);
    return c.html(
      renderWrapper({
        title: artifact.title,
        iconHref,
        brandName: deps.brandName,
        contentUrl: contentUrl.href,
        slug,
        version,
        downloadName: artifact.fileName,
        sealed,
        staticPage,
        ...(relay ? { relay } : {}),
        ...(invited && authorized.signIn
          ? {
              liveForSignedIn: {
                email: authorized.signIn.session.email,
                publicHref: `/a/${encodeURIComponent(slug)}?as=public`,
                signOutNext: `/a/${encodeURIComponent(slug)}`,
              },
            }
          : {}),
      }),
    );
  });

  app.get(ROBOTS_TXT_ROUTE, robotsTxt);

  app.get(RAW_ROUTE, createRawHandler(viewer, authorize("raw")));

  app.get("/f/:slug", async (c) => {
    const slug = c.req.param("slug");
    const resolution = await viewer.resolveFolder(slug);
    if (resolution.state === "not-found") return c.html(renderNotFound(), 404);

    return c.html(
      renderFolderPage({
        name: resolution.folder.name,
        brandName: deps.brandName,
        artifacts: resolution.artifacts.map((a) => ({
          slug: a.slug,
          title: a.title,
          kind: a.kind as ArtifactKind,
          version: a.version,
          viewCount: a.viewCount,
          createdAt: a.createdAt,
          expiresAt: a.expiresAt,
        })),
      }),
    );
  });

  app.notFound((c) => c.redirect(deps.uiBaseUrl, 302));

  return app;
}
