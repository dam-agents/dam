import type { Context } from "hono";
import { FILE_UPLOAD_ROUTE, MAX_FILE_UPLOAD_BYTES } from "agent-runtime-api";
import { AGENT_UNREACHABLE, type AgentUnreachableBody } from "api-server-api";
import { getLogger } from "../../../core/logger.js";
import { emit, EventType, type TurnOutcome } from "../../../events.js";
import {
  describeWakeFailure,
  isAgentStoppedError,
  isAgentWakeTimeoutError,
} from "../../../modules/agents/index.js";
import { agentServiceAddress } from "../../../modules/agents/infrastructure/k8s.js";
import { enforceRuntimeCall } from "../access/http-enforce.js";
import type { ApiVariables } from "../deps.js";
import { streamToAgent } from "./stream-to-agent.js";

export interface FileUploadProxyDeps {
  namespace: string;
  ensureReady: (agentId: string) => Promise<unknown>;
  maxBytes?: number;
  upstreamBase?: (agentId: string) => string;
}

type FileUploadCtx = Context<{ Variables: ApiVariables }>;

// UNIT_BOUNDARY_DESCRIPTION: the api-server end of a raw file upload — the Files panel and a chat attachment put one file into an Agent's home as the request body itself, streamed to the runtime, so its size is bounded by the upload cap and the Agent's disk and not by the 32 MB request-body bound of tRPC or a relay message. Whoever may call the runtime's `files.upload` may call this.
export function createFileUploadProxy(deps: FileUploadProxyDeps) {
  const maxBytes = deps.maxBytes ?? MAX_FILE_UPLOAD_BYTES;
  const upstreamBase =
    deps.upstreamBase ??
    ((agentId: string) =>
      `http://${agentServiceAddress(agentId, deps.namespace)}`);
  return async (c: FileUploadCtx) => {
    const actor = c.get("caller").principal.id;
    const agentId = c.req.param("id")!;
    await enforceRuntimeCall(c, agentId, ["files.upload"]);
    const path = c.req.query("path");
    if (!path) return c.json({ error: "path required" }, 400);
    const length = Number(c.req.header("content-length") ?? Number.NaN);
    if (!Number.isSafeInteger(length) || length < 0) {
      return c.json({ error: "Content-Length required" }, 411);
    }
    let emitted = false;
    const fireEmit = (outcome: TurnOutcome) => {
      if (emitted) return;
      emitted = true;
      emit({
        type: EventType.FilesImported,
        actorSub: actor,
        agentId,
        surface: c.get("surface"),
        outcome,
        bytes: length,
      });
    };
    const tooLargeMessage = `file exceeds the upload limit of ${maxBytes} bytes`;
    if (length > maxBytes) {
      fireEmit("failure");
      return c.json({ error: tooLargeMessage }, 413);
    }
    try {
      await deps.ensureReady(agentId);
    } catch (err) {
      getLogger().warn(
        { agentId, error: (err as Error).message },
        "file-upload-proxy.ensure-ready.failed",
      );
      fireEmit("failure");
      const body: AgentUnreachableBody = {
        error: AGENT_UNREACHABLE,
        ...(isAgentWakeTimeoutError(err)
          ? {
              reason: err.failure.kind,
              message: describeWakeFailure(err.failure),
            }
          : {}),
        ...(isAgentStoppedError(err)
          ? { reason: "stopped", message: "the agent is stopped" }
          : {}),
      };
      return c.json(body, 502);
    }
    const upstreamUrl = new URL(`${upstreamBase(agentId)}${FILE_UPLOAD_ROUTE}`);
    upstreamUrl.searchParams.set("path", path);
    if (c.req.query("overwrite") === "1")
      upstreamUrl.searchParams.set("overwrite", "1");
    return streamToAgent({
      upstreamUrl,
      method: "PUT",
      request: c.req.raw,
      maxBytes,
      tooLargeMessage,
      onOutcome: fireEmit,
    });
  };
}
