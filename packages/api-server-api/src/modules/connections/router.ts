import { TRPCError } from "@trpc/server";
import type { ApiContext } from "../../context.js";
import { t } from "../../trpc.js";
import { hiddenHarnessesFor } from "../features/modes.js";
import { actsOnAgent, agentTarget, onAccount } from "../../auth-procedures.js";
import {
  connectionCreateInputSchema,
  connectionDiscoverMcpInputSchema,
  connectionProbeClusterCaInputSchema,
  connectionProbeGitHubAppInputSchema,
  connectionProbeGitHubAppForConnectionInputSchema,
  connectionProbeGitHubUserTokenInputSchema,
  connectionSetGrantScopeInputSchema,
  connectionSetGrantToolAccessInputSchema,
  connectionSetToolModeInputSchema,
  connectionMoveToHostInputSchema,
  connectionAgentCatalogInputSchema,
  connectionGetAgentConnectionsInputSchema,
  connectionIdInputSchema,
  connectionSetAgentConnectionsInputSchema,
  connectionUpdateAgentConnectionsInputSchema,
  connectionSetPreferredConnectionInputSchema,
  connectionStartOAuthInputSchema,
  connectionFinishOAuthInputSchema,
  connectionUpdateInputSchema,
  connectionRequestSecretInputSchema,
  secretRequestIdInputSchema,
  secretRequestSubmitInputSchema,
} from "./schemas.js";

// UNIT_BOUNDARY_DESCRIPTION: an Environment holds no connection, whoever asks: an API key, which an agent or a script may hold, the CLI and the app are all refused, so the Owning Agent can never pass its connections to the software it runs. Granting the owner's connections on an Environment is not built yet.
async function refuseOnEnvironment(
  ctx: { agents: ApiContext["agents"] },
  agentId: string,
): Promise<void> {
  const agent = await ctx.agents.get(agentId);
  if (agent?.spec.environmentOf)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "An Environment holds no connections",
    });
}

export const connectionsRouter = t.router({
  listTemplates: onAccount({ needs: "credentials:read" }).query(({ ctx }) =>
    ctx.connections.listTemplates(),
  ),

  list: onAccount({ needs: "credentials:read" }).query(({ ctx }) =>
    ctx.connections.listAndReconcileConnections(),
  ),

  catalog: onAccount({ needs: "credentials:read" }).query(async ({ ctx }) => {
    const catalog = await ctx.connections.modelCatalog();
    const hidden = hiddenHarnessesFor(await ctx.features.flags());
    return {
      ...catalog,
      harnesses: catalog.harnesses.filter((h) => !hidden.has(h.name)),
    };
  }),

  /* UNIT_BOUNDARY_DESCRIPTION: an agent's model catalog: its granted providers, and with `unattached` every provider its owner holds, which a pick then connects. Only an unrestricted principal sees the unattached ones; an Agent Editor's and an Agent key's context reaches the agent alone, so they see its grants alone. */
  agentCatalog: actsOnAgent({
    needs: "connections:read",
    input: connectionAgentCatalogInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(async ({ ctx, input }) => {
    if (!(await ctx.agents.isOwned(input.agentId)))
      throw new TRPCError({ code: "NOT_FOUND" });
    return ctx.connections.modelCatalog(
      input.unattached && ctx.user.agentIds === "*" ? undefined : input.agentId,
    );
  }),

  /* UNIT_BOUNDARY_DESCRIPTION: the person's own create of the Connection that drives this install, one per owner: the api-server mints its key, and answers with the Connection they already hold if there is one. */
  createDam: onAccount({ needs: "credentials:manage" }).mutation(({ ctx }) =>
    ctx.connections.ensureDamConnection().then((id) => ({ id })),
  ),

  get: onAccount({ needs: "credentials:read" })
    .input(connectionIdInputSchema)
    .query(({ ctx, input }) => ctx.connections.getConnection(input.id)),

  getProviderBalance: onAccount({ needs: "credentials:read" })
    .input(connectionIdInputSchema)
    .query(({ ctx, input }) => ctx.connections.getProviderBalance(input.id)),

  recheckProviderKeys: onAccount({ needs: "credentials:manage" }).mutation(
    ({ ctx }) => ctx.connections.recheckProviderKeys(),
  ),

  checkCredential: onAccount({ needs: "credentials:manage" })
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.checkCredential(input.id)),

  create: onAccount({ needs: "credentials:manage" })
    .input(connectionCreateInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.createFromTemplate(input).then((id) => ({ id })),
    ),

  startOAuth: onAccount({ needs: "credentials:manage" })
    .input(connectionStartOAuthInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.startOAuth(input.connectionId, {
        returnTo: input.returnTo,
        popup: input.popup,
      }),
    ),

  discoverMcp: onAccount({ needs: "credentials:manage" })
    .input(connectionDiscoverMcpInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.discoverMcp(input)),

  probeClusterCa: onAccount({ needs: "credentials:manage" })
    .input(connectionProbeClusterCaInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.probeClusterCa(input)),

  finishOAuth: onAccount({ needs: "credentials:manage" })
    .input(connectionFinishOAuthInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.finishOAuth(input.ticket)),

  probeGitHubAppInstallation: onAccount({ needs: "credentials:manage" })
    .input(connectionProbeGitHubAppInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.probeGitHubAppInstallation(input),
    ),

  probeGitHubAppInstallationForConnection: onAccount({
    needs: "credentials:manage",
  })
    .input(connectionProbeGitHubAppForConnectionInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.probeGitHubAppInstallationForConnection(input),
    ),

  githubAppInstallations: onAccount({ needs: "credentials:read" })
    .input(connectionProbeGitHubUserTokenInputSchema)
    .query(({ ctx, input }) =>
      ctx.connections.listGitHubAppInstallations(input),
    ),

  probeGitHubUserTokenForConnection: onAccount({ needs: "credentials:manage" })
    .input(connectionProbeGitHubUserTokenInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.probeGitHubUserTokenForConnection(input),
    ),

  setToolMode: onAccount({ needs: "credentials:manage" })
    .input(connectionSetToolModeInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.setToolMode(input)),

  setGrantToolAccess: onAccount({ needs: "credentials:manage" })
    .input(connectionSetGrantToolAccessInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.setGrantToolAccess(input)),

  setGrantScope: onAccount({ needs: "grantScopes:manage" })
    .input(connectionSetGrantScopeInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.setGrantScope(input)),

  refreshTools: onAccount({ needs: "credentials:manage" })
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.refreshTools(input)),

  moveToHost: onAccount({ needs: "credentials:manage" })
    .input(connectionMoveToHostInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.moveToHost(input)),

  update: onAccount({ needs: "credentials:manage" })
    .input(connectionUpdateInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.update(input.id, input)),

  delete: onAccount({ needs: "credentials:manage" })
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.deleteConnection(input.id)),

  rotateDam: onAccount({ needs: "credentials:manage" })
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.rotateDamConnection(input.id),
    ),

  requestSecret: onAccount({ needs: "credentials:manage" })
    .input(connectionRequestSecretInputSchema)
    .mutation(({ ctx, input }) => ctx.secretRequests.request(input)),

  secretRequestStatus: onAccount({ needs: "credentials:manage" })
    .input(secretRequestIdInputSchema)
    .query(({ ctx, input }) => ctx.secretRequests.status(input.requestId)),

  getSecretRequest: onAccount({ needs: "credentials:manage" })
    .input(secretRequestIdInputSchema)
    .query(({ ctx, input }) => ctx.secretRequests.get(input.requestId)),

  submitSecretRequest: onAccount({ needs: "credentials:manage" })
    .input(secretRequestSubmitInputSchema)
    .mutation(({ ctx, input }) => ctx.secretRequests.submit(input)),

  cancelSecretRequest: onAccount({ needs: "credentials:manage" })
    .input(secretRequestIdInputSchema)
    .mutation(({ ctx, input }) => ctx.secretRequests.cancel(input.requestId)),

  getAgentConnections: actsOnAgent({
    needs: "connections:read",
    input: connectionGetAgentConnectionsInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(async ({ ctx, input }) => {
    /* UNIT_BOUNDARY_DESCRIPTION: an Agent the caller does not hold answers as
     * one that does not exist, so naming another owner's Agent reads nothing
     * of its grants. An Agent Editor reaches this with the owner's own
     * context, so their editor standing is what was checked above. */
    if (!(await ctx.agents.isOwned(input.agentId)))
      throw new TRPCError({ code: "NOT_FOUND" });
    return ctx.connections.getAgentConnections(input.agentId);
  }),

  setAgentConnections: actsOnAgent({
    needs: "connections:manage",
    input: connectionSetAgentConnectionsInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(async ({ ctx, input }) => {
    await refuseOnEnvironment(ctx, input.agentId);
    return ctx.connections.setAgentConnections(
      input.agentId,
      input.connectionIds,
    );
  }),

  updateAgentConnections: actsOnAgent({
    needs: "connections:manage",
    input: connectionUpdateAgentConnectionsInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(async ({ ctx, input }) => {
    await refuseOnEnvironment(ctx, input.agentId);
    return ctx.connections.updateAgentConnections(input.agentId, {
      grant: input.grant,
      revoke: input.revoke,
    });
  }),

  setPreferredConnection: actsOnAgent({
    needs: "connections:manage",
    input: connectionSetPreferredConnectionInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.connections.setPreferredConnection(input.agentId, input.connectionId),
  ),
});
