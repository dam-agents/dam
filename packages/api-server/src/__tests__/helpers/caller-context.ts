import type { ApiContext, UserIdentity } from "api-server-api";

import { createActOnAgent } from "../../apps/api-server/trpc/act-on-agent.js";
import { createAgentTargetResolver } from "../../apps/api-server/trpc/agent-target.js";

const noRecords = createAgentTargetResolver({
  schedules: { getById: async () => null },
  egressRules: { getById: async () => null },
  environments: { get: async () => null },
  approvals: { getPending: async () => null },
  artifacts: { getById: async () => null },
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: A fake ApiContext for router tests whose caller
 * is no Agent Editor. An act on one Agent is answered by the request's own
 * check: a caller bound to some Agents is refused an Agent the input names
 * outside its binding, and everyone else runs as the caller, as an owner or a
 * stranger does. No record is known here, so an input that names only a
 * schedule, an Egress Rule, an Environment or approvals names no Agent.
 */
export function callerContext(fields: object): ApiContext {
  const user = (fields as { user?: UserIdentity }).user;
  const ctx = {
    ...fields,
    actOnAgent: user
      ? createActOnAgent({
          user,
          self: () => ctx,
          agentOfTarget: noRecords,
          editorStanding: async () => null,
          subAgentParent: async () => null,
          contextFor: (identity) =>
            callerContext({ ...fields, user: identity }),
        })
      : async () => ({ ok: true as const, ctx }),
    acrossAgents: async () => ctx,
  } as unknown as ApiContext;
  return ctx;
}
