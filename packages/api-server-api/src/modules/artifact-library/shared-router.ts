import { t } from "../../trpc.js";
import { agentRef, onAgent, onAgents } from "../../access-procedures.js";
import {
  artifactContentInputSchema,
  artifactIdInputSchema,
} from "./schemas.js";
import {
  pageDataListInputSchema,
  pageDataReadInputSchema,
} from "./page-data.js";
import {
  sharedArtifactApiInputSchema,
  sharedArtifactPublishInputSchema,
  sharedArtifactsInputSchema,
} from "./shared.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The artifacts shared with an Agent. Each call is
 * first decided on the Agent that asks, never on the Agent or the account the
 * artifact belongs to, so no service of that account is made for it. The
 * service then asks the same decision about the artifact and its share list.
 */
export const sharedArtifactsRouter = t.router({
  sharedWith: onAgent({
    permission: "artifacts:read",
    input: sharedArtifactsInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => ctx.sharedArtifacts.sharedWith(input.agentId)),

  get: onAgents({ permission: "artifacts:read" })
    .input(artifactIdInputSchema)
    .query(({ ctx, input }) => ctx.sharedArtifacts.get(input.id)),

  getContent: onAgents({ permission: "artifacts:read" })
    .input(artifactContentInputSchema)
    .query(({ ctx, input }) =>
      ctx.sharedArtifacts.getContent(input.id, input.version),
    ),

  downloadUrl: onAgents({ permission: "artifacts:read" })
    .input(artifactContentInputSchema)
    .query(({ ctx, input }) =>
      ctx.sharedArtifacts.downloadUrl(input.id, input.version),
    ),

  publish: onAgents({ permission: "artifacts:manage" })
    .input(sharedArtifactPublishInputSchema)
    .mutation(({ ctx, input }) => ctx.sharedArtifacts.publish(input)),

  listPieceNames: onAgents({ permission: "artifacts:read" })
    .input(pageDataListInputSchema)
    .query(({ ctx, input }) =>
      ctx.sharedArtifacts.listPieceNames(input.id, input.prefix),
    ),

  readPiece: onAgents({ permission: "artifacts:read" })
    .input(pageDataReadInputSchema)
    .query(({ ctx, input }) =>
      ctx.sharedArtifacts.readPiece(input.id, input.name),
    ),

  callApi: onAgents({ permission: "artifacts:manage" })
    .input(sharedArtifactApiInputSchema)
    .mutation(({ ctx, input }) => ctx.sharedArtifacts.callApi(input)),
});
