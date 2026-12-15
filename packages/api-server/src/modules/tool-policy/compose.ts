import { createOpaClient } from "./infrastructure/opa-client.js";
import {
  createOpaToolDecisions,
  TOOL_ACCESS_DATA_PATH,
} from "./infrastructure/opa-tool-decisions.js";
import {
  createToolPolicySync,
  type ToolPolicySync,
} from "./services/tool-policy-sync.js";

export type { ToolPolicySync };

// UNIT_BOUNDARY_DESCRIPTION: the tool-access policy in the OPA sidecar, wired for the api-server: the sync that keeps the sidecar's copy of the tool rules in step with the database, and the decisions the egress gate's tool-access step asks for, which refuse a decision from data older than the sync's last change.
export function composeToolPolicy(opts: {
  opaUrl: string;
  data: { read(): Promise<object> };
  log: (message: string) => void;
}) {
  const opa = createOpaClient({ url: opts.opaUrl });
  const sync = createToolPolicySync({
    data: opts.data,
    store: { put: (document) => opa.putData(TOOL_ACCESS_DATA_PATH, document) },
    log: opts.log,
  });
  const decisions = createOpaToolDecisions({
    opa,
    requiredVersion: sync.required,
    refill: sync.refill,
  });
  return { sync, decisions };
}
