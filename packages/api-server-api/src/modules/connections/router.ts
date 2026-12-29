import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { hiddenHarnessesFor } from "../features/modes.js";
import { onAgent, agentRef, onAccount } from "../../access-procedures.js";
import { accountWideAgents } from "../access/targets.js";
import {
  connectionCreateInputSchema,
  connectionListSlackChannelsInputSchema,
  connectionDiscoverMcpInputSchema,
  connectionProbeClusterCaInputSchema,
  connectionProbeGitHubAppInputSchema,
  connectionProbeGitHubAppForConnectionInputSchema,
  connectionProbeGitHubUserTokenInputSchema,
  connectionSetGrantChannelsInputSchema,
  connectionSetGrantScopeInputSchema,
  connectionListToolArgumentsInputSchema,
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
  agentSecretOptionsInputSchema,
  agentSecretRequestInputSchema,
  agentSecretRequestStatusInputSchema,
  secretRequestIdInputSchema,
  secretRequestSubmitInputSchema,
} from "./schemas.js";

export const connectionsRouter = t.router({
  listTemplates: onAccount({ permission: "credentials:read" }).query(
    ({ ctx }) => ctx.connections.listTemplates(),
  ),

  list: onAccount({ permission: "credentials:read" }).query(({ ctx }) =>
    ctx.connections.listAndReconcileConnections(),
  ),

  catalog: onAccount({ permission: "credentials:read" }).query(
    async ({ ctx }) => {
      const catalog = await ctx.connections.modelCatalog();
      const hidden = hiddenHarnessesFor(await ctx.features.flags());
      return {
        ...catalog,
        harnesses: catalog.harnesses.filter((h) => !hidden.has(h.name)),
      };
    },
  ),

  /* UNIT_BOUNDARY_DESCRIPTION: an agent's model catalog: its granted providers, and with `unattached` every provider its owner holds, which a pick then connects. A Restricted Agent's catalog holds only In-house Models, of either kind. Only a request that reaches every Agent of the account sees the unattached ones; one that reaches only named Agents, such as an Agent's own key, sees the agent's grants alone. */
  agentCatalog: onAgent({
    permission: "connections:read",
    input: connectionAgentCatalogInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(async ({ ctx, input }) => {
    if (!(await ctx.agents.isOwned(input.agentId)))
      throw new TRPCError({ code: "NOT_FOUND" });
    const unattached =
      input.unattached && accountWideAgents(ctx.access) === "*";
    return ctx.connections.modelCatalog(
      unattached ? undefined : input.agentId,
      unattached && (await ctx.agents.get(input.agentId))?.restricted === true
        ? { inHouseOnly: true }
        : undefined,
    );
  }),

  /* UNIT_BOUNDARY_DESCRIPTION: the person's own create of the Connection that drives this install, one per owner: the api-server mints its key, and answers with the Connection they already hold if there is one. */
  createDam: onAccount({ permission: "credentials:manage" }).mutation(
    ({ ctx }) => ctx.connections.ensureDamConnection().then((id) => ({ id })),
  ),

  get: onAccount({ permission: "credentials:read" })
    .input(connectionIdInputSchema)
    .query(({ ctx, input }) => ctx.connections.getConnection(input.id)),

  getProviderBalance: onAccount({ permission: "credentials:read" })
    .input(connectionIdInputSchema)
    .query(({ ctx, input }) => ctx.connections.getProviderBalance(input.id)),

  recheckProviderKeys: onAccount({ permission: "credentials:manage" }).mutation(
    ({ ctx }) => ctx.connections.recheckProviderKeys(),
  ),

  checkCredential: onAccount({ permission: "credentials:manage" })
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.checkCredential(input.id)),

  create: onAccount({ permission: "credentials:manage" })
    .input(connectionCreateInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.createFromTemplate(input).then((id) => ({ id })),
    ),

  startOAuth: onAccount({ permission: "credentials:manage" })
    .input(connectionStartOAuthInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.startOAuth(input.connectionId, {
        returnTo: input.returnTo,
        popup: input.popup,
      }),
    ),

  discoverMcp: onAccount({ permission: "credentials:manage" })
    .input(connectionDiscoverMcpInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.discoverMcp(input)),

  probeClusterCa: onAccount({ permission: "credentials:manage" })
    .input(connectionProbeClusterCaInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.probeClusterCa(input)),

  finishOAuth: onAccount({ permission: "credentials:manage" })
    .input(connectionFinishOAuthInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.finishOAuth(input.ticket)),

  probeGitHubAppInstallation: onAccount({ permission: "credentials:manage" })
    .input(connectionProbeGitHubAppInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.probeGitHubAppInstallation(input),
    ),

  probeGitHubAppInstallationForConnection: onAccount({
    permission: "credentials:manage",
  })
    .input(connectionProbeGitHubAppForConnectionInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.probeGitHubAppInstallationForConnection(input),
    ),

  githubAppInstallations: onAccount({ permission: "credentials:read" })
    .input(connectionProbeGitHubUserTokenInputSchema)
    .query(({ ctx, input }) =>
      ctx.connections.listGitHubAppInstallations(input),
    ),

  probeGitHubUserTokenForConnection: onAccount({
    permission: "credentials:manage",
  })
    .input(connectionProbeGitHubUserTokenInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.probeGitHubUserTokenForConnection(input),
    ),

  setToolMode: onAccount({ permission: "credentials:manage" })
    .input(connectionSetToolModeInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.setToolMode(input)),

  setGrantToolAccess: onAccount({ permission: "credentials:manage" })
    .input(connectionSetGrantToolAccessInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.setGrantToolAccess(input)),

  setGrantScope: onAccount({ permission: "grantScopes:manage" })
    .input(connectionSetGrantScopeInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.setGrantScope(input)),

  setGrantChannels: onAccount({ permission: "grantScopes:manage" })
    .input(connectionSetGrantChannelsInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.setGrantChannels(input)),

  listSlackChannels: onAccount({ permission: "grantScopes:manage" })
    .input(connectionListSlackChannelsInputSchema)
    .query(({ ctx, input }) => ctx.connections.listSlackChannels(input)),

  refreshTools: onAccount({ permission: "credentials:manage" })
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.refreshTools(input)),

  listToolArguments: onAccount({ permission: "credentials:manage" })
    .input(connectionListToolArgumentsInputSchema)
    .query(({ ctx, input }) => ctx.connections.listToolArguments(input)),

  moveToHost: onAccount({ permission: "credentials:manage" })
    .input(connectionMoveToHostInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.moveToHost(input)),

  update: onAccount({ permission: "credentials:manage" })
    .input(connectionUpdateInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.update(input.id, input)),

  delete: onAccount({ permission: "credentials:manage" })
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) => ctx.connections.deleteConnection(input.id)),

  rotateDam: onAccount({ permission: "credentials:manage" })
    .input(connectionIdInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.connections.rotateDamConnection(input.id),
    ),

  requestSecret: onAccount({ permission: "credentials:manage" })
    .input(connectionRequestSecretInputSchema)
    .mutation(({ ctx, input }) => ctx.secretRequests.request(input)),

  secretRequestStatus: onAccount({ permission: "credentials:manage" })
    .input(secretRequestIdInputSchema)
    .query(({ ctx, input }) => ctx.secretRequests.status(input.requestId)),

  getSecretRequest: onAccount({ permission: "credentials:manage" })
    .input(secretRequestIdInputSchema)
    .query(({ ctx, input }) => ctx.secretRequests.get(input.requestId)),

  submitSecretRequest: onAccount({ permission: "credentials:manage" })
    .input(secretRequestSubmitInputSchema)
    .mutation(({ ctx, input }) => ctx.secretRequests.submit(input)),

  cancelSecretRequest: onAccount({ permission: "credentials:manage" })
    .input(secretRequestIdInputSchema)
    .mutation(({ ctx, input }) => ctx.secretRequests.cancel(input.requestId)),

  /* UNIT_BOUNDARY_DESCRIPTION: an Agent's owner asked to type a secret for that Agent on the secret page, as the Agent asked through its tool before: what may be asked and the state of a request are read on `connections:read`; asking takes `ownerRequests:manage`. Each answers a link, an id or a state, never a secret, and the request is narrowed as an Agent's is: a new Connection's secret goes only to its template's preset hosts, a new secret only to a Connection granted to that Agent, and a Connection the page makes is granted to it. */
  agentSecretOptions: onAgent({
    permission: "connections:read",
    input: agentSecretOptionsInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => ctx.agentSecretRequests.options(input.agentId)),

  requestAgentSecret: onAgent({
    permission: "ownerRequests:manage",
    input: agentSecretRequestInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input: { agentId, ...asked } }) =>
    ctx.agentSecretRequests.request(agentId, asked),
  ),

  agentSecretRequestStatus: onAgent({
    permission: "connections:read",
    input: agentSecretRequestStatusInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) =>
    ctx.agentSecretRequests.status(input.agentId, input.requestId),
  ),

  getAgentConnections: onAgent({
    permission: "connections:read",
    input: connectionGetAgentConnectionsInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(async ({ ctx, input }) => {
    /* UNIT_BOUNDARY_DESCRIPTION: the enforcement point has decided this
     * Agent already; the services are its account's, and an Agent outside
     * that account still answers as one that does not exist, so no other
     * owner's grants are ever read. */
    if (!(await ctx.agents.isOwned(input.agentId)))
      throw new TRPCError({ code: "NOT_FOUND" });
    return ctx.connections.getAgentConnections(input.agentId);
  }),

  restrictedOffer: onAgent({
    permission: "connections:read",
    input: connectionGetAgentConnectionsInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(async ({ ctx, input }) => {
    if (!(await ctx.agents.isOwned(input.agentId)))
      throw new TRPCError({ code: "NOT_FOUND" });
    return ctx.connections.restrictedOffer(input.agentId);
  }),

  setAgentConnections: onAgent({
    permission: "connections:manage",
    input: connectionSetAgentConnectionsInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.connections.setAgentConnections(input.agentId, input.connectionIds),
  ),

  updateAgentConnections: onAgent({
    permission: "connections:manage",
    input: connectionUpdateAgentConnectionsInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.connections.updateAgentConnections(input.agentId, {
      grant: input.grant,
      revoke: input.revoke,
    }),
  ),

  setPreferredConnection: onAgent({
    permission: "connections:manage",
    input: connectionSetPreferredConnectionInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.connections.setPreferredConnection(input.agentId, input.connectionId),
  ),
});
