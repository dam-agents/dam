import type { Scope } from "api-server-api";

import { useHarnessConfigStatus } from "../../agents/api/harness-config.js";
import { useAgent } from "../../agents/api/queries.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { shortProviderName } from "../../providers/lib/provider-rows.js";
import { useProviderConnections } from "../api/session-pair.js";
import { providerOfModel } from "../lib/session-pair-options.js";
import { pairSummary } from "../lib/session-settings.js";
import { PairSummary } from "./session-pair-trigger.js";

/** UNIT_BOUNDARY_DESCRIPTION: a stored pick of an agent's, such as a schedule's own values, as the same one-line summary: the provider named by the model's alias, the effort read from the agent's harness. A viewer who does not hold `connections:read` or `settings:read` on the Agent is not asked for that part, and the summary says the model alone. */
export function StoredPairSummary({
  agentId,
  harness,
  model,
  settings,
}: {
  agentId: string;
  harness: string;
  model: string;
  settings: Readonly<Record<string, string>>;
}) {
  const access = useAgent(agentId)?.access;
  const idWith = (scope: Scope) =>
    access && holds(access, scope) ? agentId : null;
  const carried = useHarnessConfigStatus(idWith("settings:read")).data
    ?.harnesses;
  const providersOf = idWith("connections:read");
  const { owned } = useProviderConnections(providersOf);
  return (
    <PairSummary
      harness={harness}
      label={pairSummary(model, {
        settings,
        capability: carried?.find((h) => h.name === harness),
        provider: (() => {
          const connection = providersOf && providerOfModel(model, owned);
          return connection ? shortProviderName(connection) : undefined;
        })(),
      })}
    />
  );
}
