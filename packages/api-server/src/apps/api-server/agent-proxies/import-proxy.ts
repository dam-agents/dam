import type { Context } from "hono";
import { getLogger } from "../../../core/logger.js";
import { securityLog } from "../../../core/security-log.js";
import { emit, EventType, type TurnOutcome } from "../../../events.js";
import {
  isAgentStoppedError,
  isAgentWakeTimeoutError,
} from "../../../modules/agents/index.js";
import { agentServiceAddress } from "../../../modules/agents/infrastructure/k8s.js";
import { clientIp, hasAgentBinding } from "../admission/auth.js";
import { holdsScope } from "api-server-api";
import type { ApiVariables } from "../deps.js";
import { streamToAgent } from "./stream-to-agent.js";

export interface ImportProxyDeps {
  namespace: string;
  maxImportBundleBytes: number;
  verifyOwner: (agentId: string, ownerSub: string) => Promise<boolean>;
  ensureReady: (agentId: string) => Promise<unknown>;
}

type ImportCtx = Context<{
  Variables: ApiVariables;
}>;

export function createImportProxy(deps: ImportProxyDeps) {
  return async (c: ImportCtx) => {
    const user = c.get("user");
    const agentId = c.req.param("id")!;
    if (!(await deps.verifyOwner(agentId, user.sub))) {
      securityLog("warn", "authz.owner_mismatch", {
        category: "authz",
        actor: user.sub,
        actorKind: "user",
        agentId,
        decision: "deny",
        reason: "not-owner",
        sourceIp: clientIp(c),
        detail: { surface: "import" },
      });
      return c.json({ error: "not found" }, 404);
    }
    if (!holdsScope(user, "sessions:manage")) {
      return c.json(
        { error: "forbidden", message: "Requires sessions:manage" },
        403,
      );
    }
    if (!hasAgentBinding(user, agentId)) {
      return c.json(
        {
          error: "forbidden",
          message: `API key is not bound to agent ${agentId}`,
        },
        403,
      );
    }
    const lengthHeader = c.req.header("content-length");
    if (!lengthHeader) {
      return c.json(
        { error: "Content-Length required for import upload" },
        411,
      );
    }
    const length = Number.parseInt(lengthHeader, 10);
    if (!Number.isFinite(length) || length < 0) {
      return c.json({ error: "invalid Content-Length" }, 400);
    }
    let emitted = false;
    const fireEmit = (outcome: TurnOutcome) => {
      if (emitted) return;
      emitted = true;
      emit({
        type: EventType.FilesImported,
        actorSub: user.sub,
        agentId,
        surface: c.get("surface"),
        outcome,
        bytes: length,
      });
    };
    if (length > deps.maxImportBundleBytes) {
      fireEmit("failure");
      return c.json(
        {
          error: `bundle exceeds maximum size of ${deps.maxImportBundleBytes} bytes`,
        },
        413,
      );
    }
    try {
      await deps.ensureReady(agentId);
    } catch (err) {
      getLogger().warn(
        { agentId, error: (err as Error).message },
        "import-proxy.ensure-ready.failed",
      );
      fireEmit("failure");
      return c.json(
        {
          error: "instance unreachable",
          ...(isAgentWakeTimeoutError(err) ? { reason: err.failure.kind } : {}),
          ...(isAgentStoppedError(err) ? { reason: "stopped" } : {}),
        },
        502,
      );
    }
    return streamToAgent({
      upstreamUrl: new URL(
        `http://${agentServiceAddress(agentId, deps.namespace)}/api/import`,
      ),
      method: "POST",
      request: c.req.raw,
      maxBytes: deps.maxImportBundleBytes,
      tooLargeMessage: `bundle exceeds maximum size of ${deps.maxImportBundleBytes} bytes`,
      onOutcome: fireEmit,
    });
  };
}
