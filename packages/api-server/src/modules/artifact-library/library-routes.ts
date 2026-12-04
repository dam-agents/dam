import { Hono } from "hono";
import { AGENT_SCOPES } from "api-server-api";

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

  /* UNIT_BOUNDARY_DESCRIPTION: an upload stages content for a new artifact or a new version, so it asks what creating one asks: a caller who manages Agents, of every Agent. A download asks what reading an artifact asks: any scope on Agents; a key bound to some Agents then finds only their artifacts. */
  routes.post("/upload", async (c) => {
    const user = c.get("user");
    if (!user.scopes.includes("agents:manage"))
      return c.json(
        { error: "forbidden", message: "Requires agents:manage" },
        403,
      );
    if (user.agentIds !== "*")
      return c.json(
        {
          error: "forbidden",
          message: "Requires a key that is not bound to specific agents",
        },
        403,
      );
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

    const key = stagingKey(user.sub, fileName);
    await deps.artifacts.put({
      key,
      content: body,
      contentType: c.req.header("content-type") ?? "application/octet-stream",
    });
    return c.json({ uploadRef: key });
  });

  routes.get("/:id/download", async (c) => {
    const user = c.get("user");
    if (!AGENT_SCOPES.some((scope) => user.scopes.includes(scope)))
      return c.json(
        {
          error: "forbidden",
          message: `Requires one of: ${AGENT_SCOPES.join(", ")}`,
        },
        403,
      );
    const id = c.req.param("id");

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
          actor: user.sub,
          actorKind: "user",
          target: id,
          result,
          ...(reason ? { reason } : {}),
          detail,
        },
      );

    const scope = artifactScopeOf(user.agentIds);
    const ref = await deps
      .artifactLibraryFor(user.sub, c.get("surface"), scope ? { scope } : {})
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
