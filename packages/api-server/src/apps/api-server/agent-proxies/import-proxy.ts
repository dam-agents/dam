import type { Context } from "hono";
import { getLogger } from "../../../core/logger.js";
import type { TransferBudget } from "../../../core/transfer-budget.js";
import { emit, EventType, type TurnOutcome } from "../../../events.js";
import {
  isAgentStoppedError,
  isAgentWakeTimeoutError,
} from "../../../modules/agents/index.js";
import { agentServiceAddress } from "../../../modules/agents/infrastructure/k8s.js";
import { enforceRuntimeCall } from "../access/http-enforce.js";
import type { ApiVariables } from "../deps.js";
import { busyTransfers } from "./busy-transfers.js";
import { streamToAgent } from "./stream-to-agent.js";

export interface ImportProxyDeps {
  namespace: string;
  maxImportBundleBytes: number;
  budget: TransferBudget;
  ensureReady: (agentId: string) => Promise<unknown>;
}

type ImportCtx = Context<{
  Variables: ApiVariables;
}>;

export function createImportProxy(deps: ImportProxyDeps) {
  return async (c: ImportCtx) => {
    const actor = c.get("caller").principal.id;
    const agentId = c.req.param("id")!;
    await enforceRuntimeCall(c, agentId, ["files.import"]);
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
        actorSub: actor,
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
    const lease = await deps.budget.acquire(actor);
    if (!lease) {
      fireEmit("failure");
      return busyTransfers(c);
    }
    return streamToAgent({
      upstreamUrl: new URL(
        `http://${agentServiceAddress(agentId, deps.namespace)}/api/import`,
      ),
      method: "POST",
      request: c.req.raw,
      maxBytes: deps.maxImportBundleBytes,
      tooLargeMessage: `bundle exceeds maximum size of ${deps.maxImportBundleBytes} bytes`,
      budget: deps.budget,
      lease,
      onOutcome: fireEmit,
    });
  };
}
