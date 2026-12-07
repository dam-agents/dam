import { trpcCall } from "../../shared/trpc/classify.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import {
  defaultHarnessOf,
  modelProviders,
  type AgentModelsView,
} from "../domain/agent-models.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: a part that cannot be read, such as the
 * providers for an API key without credentials:read, is null with its
 * reason under `unreadable`, so the rest of the view still shows and a
 * failed read never looks like a default that is not set.
 * `defaultHarness` is the saved chat default's harness. The runtime's own
 * default is the fallback when none is saved or the defaults cannot be read.
 */
export async function readAgentModels(
  trpc: TrpcClient,
  agentId: string,
): Promise<AgentModelsView> {
  const [granted, connections, status, defaults] = await Promise.all([
    trpcCall(async () =>
      (
        await trpc.connections.getAgentConnections.query({ agentId })
      ).connections.map((c) => c.connectionId),
    ),
    trpcCall(() => trpc.connections.list.query()),
    trpcCall(() => trpc.harnessConfig.status.query({ agentId })),
    trpcCall(() => trpc.harnessConfig.sessionDefaults.query({ agentId })),
  ]);
  const providersFailed = !granted.ok
    ? granted.error
    : !connections.ok
      ? connections.error
      : null;
  return {
    providers:
      granted.ok && connections.ok
        ? modelProviders(connections.value, granted.value)
        : null,
    harnesses: status.ok
      ? (status.value.harnesses?.map((h) => h.name) ?? null)
      : null,
    defaultHarness: defaultHarnessOf(
      defaults.ok ? defaults.value.chat : null,
      status.ok ? status.value.defaultHarness : null,
    ),
    defaults: defaults.ok ? defaults.value : null,
    unreadable: {
      ...(providersFailed && { providers: providersFailed.reason }),
      ...(!status.ok && { harnesses: status.error.reason }),
      ...(!defaults.ok && { defaults: defaults.error.reason }),
    },
  };
}
