import { TRPCError } from "@trpc/server";
import type { ApiContext } from "../../context.js";
import { t } from "../../trpc.js";
import { hiddenHarnessesFor } from "../features/modes.js";
import {
  agentPermission,
  agentTarget,
  checkAgentBinding,
  manageAgentsProcedure,
  manageCredentialsProcedure,
  readAgentProcedure,
  readCredentialsProcedure,
  requireWildcardBinding,
} from "../../auth-procedures.js";
import {
  connectionCreateInputSchema,
  connectionDiscoverMcpInputSchema,
  connectionProbeClusterCaInputSchema,
  connectionProbeGitHubAppInputSchema,
  connectionProbeGitHubAppForConnectionInputSchema,
  connectionUpdateGitHubAppScopeInputSchema,
  connectionCreateFromParentInputSchema,
  connectionProbeGitHubUserTokenInputSchema,
  connectionUpdateGitHubUserTokenScopeInputSchema,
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
  listTemplates: readCredentialsProcedure.query(({ ctx }) =>
    ctx.connections.listTemplates(),
  ),

  list: readCredentialsProcedure.query(({ ctx }) =>
    ctx.connections.listAndReconcileConnections(),
  ),

  catalog: readCredentialsProcedure
    .use(requireWildcardBinding)
    .query(async ({ ctx }) => {
      const catalog = await ctx.connections.modelCatalog();
      const hidden = hiddenHarnessesFor(await ctx.features.flags());
      return {
        ...catalog,
        harnesses: catalog.harnesses.filter((h) => !hidden.has(h.name)),
      };
    }),

  /* UNIT_BOUNDARY_DESCRIPTION: an agent's model catalog: its granted providers, and with `unattached` every provider its owner holds, which a pick then connects. Only an unrestricted principal sees the unattached ones; an Agent Editor's and a bound key's context is bound to the agent, so they see its grants alone. */
  agentCatalog: readAgentProcedure
    .input(connectionAgentCatalogInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.agentId)))
    .query(async ({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      if (!(await ctx.agents.isOwned(input.agentId)))
        throw new TRPCError({ code: "NOT_FOUND" });
      return ctx.connections.modelCatalog(
        input.unattached && ctx.user.agentIds === "*"
          ? undefined
          : input.agentId,
      );
    }),

  /* UNIT_BOUNDARY_DESCRIPTION: the person's own create of the Connection that drives this install, one per owner: the api-server mints its key, and answers with the Connection they already hold if there is one. */
  createDam: manageCredentialsProcedure.mutation(({ ctx }) =>
    ctx.connections.ensureDamConnection().then((id) => ({ id })),
  ),

  get: readCredentialsProcedure
    .input(connectionIdInputSchema)
    .query(({ ctx, input }) => ctx.connections.getConnection(input.id)),

  getProviderBalance: readCredentialsProcedure
    .input(connectionIdInputSchema)
    .query(({ ctx, input }) => ctx.connections.getProviderBalance(input.id)),

  recheckProviderKeys: manageCredentialsProcedure.mutation(({ ctx }) =>
    ctx.connections.recheckProviderKeys(),
  ),

  checkCredential: manageCredentialsProcedure
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.checkCredential(input.id)),

  create: manageCredentialsProcedure
    .input(connectionCreateInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.createFromTemplate(input).then((id) => ({ id })),
    ),

  startOAuth: manageCredentialsProcedure
    .input(connectionStartOAuthInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.startOAuth(input.connectionId, {
        returnTo: input.returnTo,
        popup: input.popup,
      }),
    ),

  discoverMcp: manageCredentialsProcedure
    .input(connectionDiscoverMcpInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.discoverMcp(input)),

  probeClusterCa: manageCredentialsProcedure
    .input(connectionProbeClusterCaInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.probeClusterCa(input)),

  probeGitHubAppInstallation: manageCredentialsProcedure
    .input(connectionProbeGitHubAppInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.probeGitHubAppInstallation(input),
    ),

  probeGitHubAppInstallationForConnection: manageCredentialsProcedure
    .input(connectionProbeGitHubAppForConnectionInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.probeGitHubAppInstallationForConnection(input),
    ),

  updateGitHubAppScope: manageCredentialsProcedure
    .input(connectionUpdateGitHubAppScopeInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.updateGitHubAppScope(input)),

  createFromParent: manageCredentialsProcedure
    .input(connectionCreateFromParentInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.createFromParent(input).then((id) => ({ id })),
    ),

  githubAppInstallations: readCredentialsProcedure
    .input(connectionProbeGitHubUserTokenInputSchema)
    .query(({ ctx, input }) =>
      ctx.connections.listGitHubAppInstallations(input),
    ),

  probeGitHubUserTokenForConnection: manageCredentialsProcedure
    .input(connectionProbeGitHubUserTokenInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.probeGitHubUserTokenForConnection(input),
    ),

  updateGitHubUserTokenScope: manageCredentialsProcedure
    .input(connectionUpdateGitHubUserTokenScopeInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.updateGitHubUserTokenScope(input),
    ),

  setToolMode: manageCredentialsProcedure
    .input(connectionSetToolModeInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.setToolMode(input)),

  setGrantToolAccess: manageCredentialsProcedure
    .input(connectionSetGrantToolAccessInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.setGrantToolAccess(input)),

  refreshTools: manageCredentialsProcedure
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.refreshTools(input)),

  moveToHost: manageCredentialsProcedure
    .input(connectionMoveToHostInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.moveToHost(input)),

  update: manageCredentialsProcedure
    .input(connectionUpdateInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.update(input.id, input)),

  delete: manageCredentialsProcedure
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.deleteConnection(input.id)),

  rotateDam: manageCredentialsProcedure
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.rotateDamConnection(input.id),
    ),

  requestSecret: manageCredentialsProcedure
    .input(connectionRequestSecretInputSchema)
    .mutation(({ ctx, input }) => ctx.secretRequests.request(input)),

  secretRequestStatus: manageCredentialsProcedure
    .input(secretRequestIdInputSchema)
    .query(({ ctx, input }) => ctx.secretRequests.status(input.requestId)),

  getSecretRequest: manageCredentialsProcedure
    .input(secretRequestIdInputSchema)
    .query(({ ctx, input }) => ctx.secretRequests.get(input.requestId)),

  submitSecretRequest: manageCredentialsProcedure
    .input(secretRequestSubmitInputSchema)
    .mutation(({ ctx, input }) => ctx.secretRequests.submit(input)),

  cancelSecretRequest: manageCredentialsProcedure
    .input(secretRequestIdInputSchema)
    .mutation(({ ctx, input }) => ctx.secretRequests.cancel(input.requestId)),

  getAgentConnections: readAgentProcedure
    .input(connectionGetAgentConnectionsInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.agentId)))
    .query(async ({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      /* UNIT_BOUNDARY_DESCRIPTION: an Agent the caller does not hold answers as
       * one that does not exist, so naming another owner's Agent reads nothing
       * of its grants. An Agent Editor reaches this with the owner's own
       * context, so their editor standing is what was checked above. */
      if (!(await ctx.agents.isOwned(input.agentId)))
        throw new TRPCError({ code: "NOT_FOUND" });
      return ctx.connections.getAgentConnections(input.agentId);
    }),

  setAgentConnections: manageAgentsProcedure
    .input(connectionSetAgentConnectionsInputSchema)
    .use(agentPermission("connections", (input) => agentTarget(input.agentId)))
    .mutation(async ({ ctx, input }) => {
      await refuseOnEnvironment(ctx, input.agentId);
      return ctx.connections.setAgentConnections(
        input.agentId,
        input.connectionIds,
      );
    }),

  updateAgentConnections: manageAgentsProcedure
    .input(connectionUpdateAgentConnectionsInputSchema)
    .use(agentPermission("connections", (input) => agentTarget(input.agentId)))
    .mutation(async ({ ctx, input }) => {
      await refuseOnEnvironment(ctx, input.agentId);
      return ctx.connections.updateAgentConnections(input.agentId, {
        grant: input.grant,
        revoke: input.revoke,
      });
    }),

  setPreferredConnection: manageAgentsProcedure
    .input(connectionSetPreferredConnectionInputSchema)
    .use(agentPermission("connections", (input) => agentTarget(input.agentId)))
    .mutation(({ ctx, input }) =>
      ctx.connections.setPreferredConnection(input.agentId, input.connectionId),
    ),
});
