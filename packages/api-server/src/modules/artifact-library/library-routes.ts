import { Hono } from "hono";
import { ownerOfAccount } from "api-server-api";

import { securityLog } from "../../core/security-log.js";
import type { ArtifactService } from "../artifacts/services/artifact-service.js";
import { contentDisposition } from "../../core/content-disposition.js";
import { downloadFileName } from "./domain/artifact-kind.js";
import { stagingKey } from "./domain/storage-key.js";
import { parseVersion } from "./viewer/authorize.js";
import {
  artifactScopeOf,
  type ArtifactLibraryServiceImpl,
  type ArtifactScope,
} from "./services/artifact-library-service.js";
import type { ApiVariables } from "../../core/http-context.js";

const tooLargeBody = (maxBytes: number) => ({
  error: `artifact exceeds the ${maxBytes}-byte cap`,
  maxBytes,
});

export interface ArtifactLibraryRoutesDeps {
  artifactLibraryFor: (
    owner: string,
    surface: string,
    opts?: { scope?: ArtifactScope },
  ) => ArtifactLibraryServiceImpl;
  artifacts: ArtifactService;
}

export function createArtifactLibraryRoutes(deps: ArtifactLibraryRoutesDeps) {
  const routes = new Hono<{
    Variables: ApiVariables;
  }>();

  routes.post("/upload", async (c) => {
    const access = await c.get("enforce")("artifacts:manage", {
      on: "account",
    });
    const fileName = c.req.query("filename");
    if (!fileName) return c.json({ error: "filename query is required" }, 400);

    const lengthHeader = c.req.header("content-length");
    if (!lengthHeader) {
      return c.json({ error: "Content-Length required" }, 411);
    }
    const declared = Number.parseInt(lengthHeader, 10);
    if (!Number.isFinite(declared) || declared < 0) {
      return c.json({ error: "invalid Content-Length" }, 400);
    }
    if (declared > deps.artifacts.maxBytes) {
      return c.json(tooLargeBody(deps.artifacts.maxBytes), 413);
    }
    const body = Buffer.from(await c.req.arrayBuffer());
    if (body.byteLength === 0) return c.json({ error: "empty body" }, 400);
    if (body.byteLength > deps.artifacts.maxBytes) {
      return c.json(tooLargeBody(deps.artifacts.maxBytes), 413);
    }

    const key = stagingKey(ownerOfAccount(access.account), fileName);
    await deps.artifacts.put({
      key,
      content: body,
      contentType: c.req.header("content-type") ?? "application/octet-stream",
    });
    return c.json({ uploadRef: key });
  });

  routes.get("/:id/download", async (c) => {
    const id = c.req.param("id");
    const access = await c.get("enforce")("artifacts:read", {
      on: "agent",
      agent: { kind: "artifact", artifactId: id },
    });

    const audit = (
      result: "success" | "failure",
      detail: Record<string, unknown>,
      reason?: string,
    ) =>
      securityLog(
        result === "success" ? "info" : "warn",
        "artifact_library.download",
        {
          category: "resource",
          actor: access.actor.id,
          actorKind: access.actor.kind,
          target: id,
          result,
          ...(reason ? { reason } : {}),
          detail,
        },
      );

    const scope = artifactScopeOf(access.agents, access.withheld);
    const ref = await deps
      .artifactLibraryFor(
        ownerOfAccount(access.account),
        c.get("surface"),
        scope ? { scope } : {},
      )
      .resolveContentRef(id, parseVersion(c.req.query("v")));
    if (!ref) {
      audit("failure", {}, "artifact or version not found");
      return c.json({ error: "not found" }, 404);
    }

    const filename = downloadFileName(ref.fileName);
    const directUrl = await deps.artifacts.createDownloadUrl(
      ref.storageRef,
      filename,
    );
    if (directUrl) {
      audit("success", { mode: "direct", version: ref.version });
      return c.json({ url: directUrl });
    }

    const blob = await deps.artifacts.getStream(ref.storageRef);
    if (!blob) {
      audit("failure", { mode: "relay" }, "blob missing from the store");
      return c.json({ error: "not found" }, 404);
    }
    audit("success", { mode: "relay", version: ref.version });
    return new Response(blob.stream, {
      headers: {
        "Content-Type": ref.contentType || "application/octet-stream",
        "Content-Length": String(blob.sizeBytes),
        "Content-Disposition": contentDisposition(filename),
      },
    });
  });

  return routes;
}
