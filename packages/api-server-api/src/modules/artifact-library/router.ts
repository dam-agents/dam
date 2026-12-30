import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import {
  onAgents,
  onAgent,
  agentRef,
  onAccount,
} from "../../access-procedures.js";
import { actingAgentOf, type RequestAccess } from "../access/targets.js";
import { signedInEmailOf } from "../access/principals.js";
import {
  artifactAgentInputSchema,
  artifactCallAgentApiInputSchema,
  artifactContentInputSchema,
  artifactCreateInputSchema,
  artifactIdInputSchema,
  artifactListInputSchema,
  artifactPromptChoiceInputSchema,
  artifactSendPromptInputSchema,
  artifactSharingInputSchema,
  artifactUpdateInputSchema,
  artifactUploadInputSchema,
  folderCreateInputSchema,
  folderIdInputSchema,
  folderUpdateInputSchema,
} from "./schemas.js";
import {
  artifactListConversationsInputSchema,
  artifactOpenConversationInputSchema,
} from "./conversation.js";
import {
  pageDataListInputSchema,
  pageDataReadInputSchema,
  pageDataWriteInputSchema,
} from "./page-data.js";

/* UNIT_BOUNDARY_DESCRIPTION: whom a new version of an artifact is written by: the Agent whose key makes the call, or the owner. */
const attributionOf = (access: RequestAccess) => {
  const agentId = actingAgentOf(access);
  return agentId ? { agentId } : { user: true as const };
};

export const artifactLibraryRouter = t.router({
  list: onAgent({
    permission: "artifacts:read",
    input: artifactListInputSchema.optional(),
    agent: (input) => agentRef(input?.agentId),
  }).query(({ ctx, input }) => ctx.artifactLibrary.list(input)),

  get: onAgent({
    permission: "artifacts:read",
    input: artifactIdInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).query(async ({ ctx, input }) => {
    const artifact = await ctx.artifactLibrary.get(input.id);
    if (!artifact) throw new TRPCError({ code: "NOT_FOUND" });
    return artifact;
  }),

  getContent: onAgent({
    permission: "artifacts:read",
    input: artifactContentInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).query(async ({ ctx, input }) => {
    const content = await ctx.artifactLibrary.getContent(
      input.id,
      input.version,
    );
    if (!content) throw new TRPCError({ code: "NOT_FOUND" });
    return content;
  }),

  preview: onAgent({
    permission: "artifacts:read",
    input: artifactContentInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).query(({ ctx, input }) =>
    ctx.artifactLibrary.getPreview(input.id, input.version),
  ),

  pageData: onAgent({
    permission: "artifacts:read",
    input: pageDataListInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).query(({ ctx, input }) =>
    ctx.artifactLibrary.listPageData(input.id, input.prefix),
  ),

  readPiece: onAgent({
    permission: "artifacts:read",
    input: pageDataReadInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).query(({ ctx, input }) =>
    ctx.artifactLibrary.readPiece(input.id, input.name),
  ),

  listPieceNames: onAgent({
    permission: "artifacts:read",
    input: pageDataListInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).query(({ ctx, input }) =>
    ctx.artifactLibrary.listPieceNames(input.id, input.prefix),
  ),

  pageState: onAgent({
    permission: "artifacts:read",
    input: artifactIdInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).query(({ ctx, input }) => ctx.artifactLibrary.pageState(input.id)),

  snapshotCheck: onAgent({
    permission: "artifacts:read",
    input: artifactIdInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).query(({ ctx, input }) =>
    ctx.artifactLibrary.getSnapshotCheckHtml(input.id),
  ),

  listVersions: onAgent({
    permission: "artifacts:read",
    input: artifactIdInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).query(({ ctx, input }) => ctx.artifactLibrary.listVersions(input.id)),

  create: onAgent({
    permission: "artifacts:manage",
    input: artifactCreateInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input: { agentId, data, ...rest } }) => {
    const acting = actingAgentOf(ctx.access);
    const owningAgent = agentId ?? acting;
    return ctx.artifactLibrary.create(
      rest,
      {
        author: acting === undefined ? "user" : "agent",
        ...(owningAgent === undefined ? {} : { agentId: owningAgent }),
      },
      data === undefined ? undefined : { pieces: data },
    );
  }),

  update: onAgent({
    permission: "artifacts:manage",
    input: artifactUpdateInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).mutation(({ ctx, input: { id, data, ...rest } }) =>
    ctx.artifactLibrary.update(
      id,
      rest,
      attributionOf(ctx.access),
      data === undefined ? undefined : { pieces: data },
    ),
  ),

  writePageData: onAgent({
    permission: "artifacts:manage",
    input: pageDataWriteInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).mutation(({ ctx, input: { id, ...write } }) =>
    ctx.artifactLibrary.writePageData(id, write),
  ),

  uploadUrl: onAgents({ permission: "artifacts:manage" })
    .input(artifactUploadInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.artifactLibrary.createUploadUrl(input.fileName),
    ),

  downloadUrl: onAgent({
    permission: "artifacts:read",
    input: artifactContentInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).query(({ ctx, input }) =>
    ctx.artifactLibrary.createAgentDownloadUrl(
      input.id,
      input.version,
      ctx.access.actor,
    ),
  ),

  setSharing: onAgent({
    permission: "artifacts:manage",
    input: artifactSharingInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).mutation(({ ctx, input: { id, ...rest } }) =>
    ctx.artifactLibrary.setSharing(id, rest),
  ),

  agentViewers: onAgent({
    permission: "artifacts:read",
    input: artifactIdInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).query(({ ctx, input }) => ctx.artifactLibrary.agentViewers(input.id)),

  refreshSnapshot: onAgent({
    permission: "artifacts:manage",
    input: artifactIdInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).mutation(({ ctx, input }) =>
    ctx.artifactLibrary.refreshSnapshot(input.id),
  ),

  delete: onAgent({
    permission: "artifacts:manage",
    input: artifactIdInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.id }),
  }).mutation(({ ctx, input }) => ctx.artifactLibrary.delete(input.id)),

  listFolders: onAccount({ permission: "artifacts:read" }).query(({ ctx }) =>
    ctx.artifactLibrary.listFolders(),
  ),

  createFolder: onAccount({ permission: "artifacts:manage" })
    .input(folderCreateInputSchema)
    .mutation(({ ctx, input }) => ctx.artifactLibrary.createFolder(input.name)),

  updateFolder: onAccount({ permission: "artifacts:manage" })
    .input(folderUpdateInputSchema)
    .mutation(({ ctx, input: { id, ...rest } }) =>
      ctx.artifactLibrary.updateFolder(id, rest),
    ),

  deleteFolder: onAccount({ permission: "artifacts:manage" })
    .input(folderIdInputSchema)
    .mutation(({ ctx, input }) => ctx.artifactLibrary.deleteFolder(input.id)),

  folderShareUrl: onAccount({ permission: "artifacts:read" })
    .input(folderIdInputSchema)
    .query(({ ctx, input }) => ctx.artifactLibrary.folderShareUrl(input.id)),

  callAgentApi: onAgent({
    permission: "sessions:manage",
    input: artifactCallAgentApiInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.artifactId }),
  }).mutation(({ ctx, input }) =>
    ctx.artifactLibrary.callAgentApi(input, {
      agentIds: ctx.access.agents,
      email: signedInEmailOf(ctx.caller),
    }),
  ),

  sendPrompt: onAgent({
    permission: "sessions:manage",
    input: artifactSendPromptInputSchema,
    agent: (input) => ({ kind: "artifact", artifactId: input.artifactId }),
  }).mutation(({ ctx, input }) =>
    ctx.artifactLibrary.sendPrompt(input, { agentIds: ctx.access.agents }),
  ),

  openConversation: onAgents({ permission: "sessions:manage" })
    .input(artifactOpenConversationInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.artifactLibrary.openConversation(input, {
        agentIds: ctx.access.agents,
        actor: ctx.access.actor,
      }),
    ),

  listConversations: onAgents({ permission: "sessions:manage" })
    .input(artifactListConversationsInputSchema)
    .query(({ ctx, input }) =>
      ctx.artifactLibrary.listConversations(input, {
        agentIds: ctx.access.agents,
        actor: ctx.access.actor,
      }),
    ),

  promptChoice: onAgents({ permission: "artifacts:read" })
    .input(artifactIdInputSchema)
    .query(({ ctx, input }) =>
      ctx.artifactLibrary.promptChoice(input.id, {
        agentIds: ctx.access.agents,
      }),
    ),

  agentPromptChoices: onAgent({
    permission: "artifacts:read",
    input: artifactAgentInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.artifactLibrary.agentPromptChoices(input.agentId, {
      agentIds: ctx.access.agents,
    });
  }),

  setPromptChoice: onAccount({ permission: "artifacts:manage" })
    .input(artifactPromptChoiceInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.artifactLibrary.setPromptChoice(input, {
        agentIds: ctx.access.agents,
      }),
    ),
});
