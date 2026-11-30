import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import {
  checkAgentBinding,
  manageAgentsProcedure,
  operateAgentsProcedure,
  readBoundAgentProcedure,
  readOwnerProcedure,
} from "../../auth-procedures.js";
import { editorEmailOf } from "../agents/editor-email.js";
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
  artifactTouchListInputSchema,
  artifactUpdateInputSchema,
  artifactUploadUrlInputSchema,
  folderCreateInputSchema,
  folderIdInputSchema,
  folderUpdateInputSchema,
} from "./schemas.js";

/* UNIT_BOUNDARY_DESCRIPTION: a read of the library that a key bound to one Agent makes within that Agent's artifacts, which the library's scope holds it to. A key bound to several Agents has no one Agent to read as, so it is refused. */
const artifactReadProcedure = readBoundAgentProcedure.use(({ ctx, next }) => {
  if (ctx.user.agentIds !== "*" && ctx.user.agentIds.length !== 1)
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "a key bound to several agents reads no artifacts; use a key bound to one agent",
    });
  return next();
});

export const artifactLibraryRouter = t.router({
  touches: readBoundAgentProcedure
    .input(artifactTouchListInputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.artifactLibrary.listTouches(input);
    }),
  list: artifactReadProcedure
    .input(artifactListInputSchema.optional())
    .query(({ ctx, input }) => ctx.artifactLibrary.list(input)),

  get: artifactReadProcedure
    .input(artifactIdInputSchema)
    .query(async ({ ctx, input }) => {
      const artifact = await ctx.artifactLibrary.get(input.id);
      if (!artifact) throw new TRPCError({ code: "NOT_FOUND" });
      return artifact;
    }),

  getContent: artifactReadProcedure
    .input(artifactContentInputSchema)
    .query(async ({ ctx, input }) => {
      const content = await ctx.artifactLibrary.getContent(
        input.id,
        input.version,
      );
      if (!content) throw new TRPCError({ code: "NOT_FOUND" });
      return content;
    }),

  preview: artifactReadProcedure
    .input(artifactContentInputSchema)
    .query(({ ctx, input }) =>
      ctx.artifactLibrary.getPreviewHtml(input.id, input.version),
    ),

  listVersions: artifactReadProcedure
    .input(artifactIdInputSchema)
    .query(({ ctx, input }) => ctx.artifactLibrary.listVersions(input.id)),

  create: manageAgentsProcedure
    .input(artifactCreateInputSchema)
    .mutation(({ ctx, input: { agentId, ...rest } }) =>
      ctx.artifactLibrary.create(rest, {
        author: "user",
        ...(agentId === undefined ? {} : { agentId }),
      }),
    ),

  update: manageAgentsProcedure
    .input(artifactUpdateInputSchema)
    .mutation(({ ctx, input: { id, ...rest } }) =>
      ctx.artifactLibrary.update(id, rest, { user: true }),
    ),

  setSharing: manageAgentsProcedure
    .input(artifactSharingInputSchema)
    .mutation(({ ctx, input: { id, ...rest } }) =>
      ctx.artifactLibrary.setSharing(id, rest),
    ),

  delete: manageAgentsProcedure
    .input(artifactIdInputSchema)
    .mutation(({ ctx, input }) => ctx.artifactLibrary.delete(input.id)),

  createUploadUrl: manageAgentsProcedure
    .input(artifactUploadUrlInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.artifactLibrary.createUploadUrl(input.fileName),
    ),

  listFolders: readOwnerProcedure.query(({ ctx }) =>
    ctx.artifactLibrary.listFolders(),
  ),

  createFolder: manageAgentsProcedure
    .input(folderCreateInputSchema)
    .mutation(({ ctx, input }) => ctx.artifactLibrary.createFolder(input.name)),

  updateFolder: manageAgentsProcedure
    .input(folderUpdateInputSchema)
    .mutation(({ ctx, input: { id, ...rest } }) =>
      ctx.artifactLibrary.updateFolder(id, rest),
    ),

  deleteFolder: manageAgentsProcedure
    .input(folderIdInputSchema)
    .mutation(({ ctx, input }) => ctx.artifactLibrary.deleteFolder(input.id)),

  folderShareUrl: readOwnerProcedure
    .input(folderIdInputSchema)
    .query(({ ctx, input }) => ctx.artifactLibrary.folderShareUrl(input.id)),

  callAgentApi: operateAgentsProcedure
    .input(artifactCallAgentApiInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.artifactLibrary.callAgentApi(input, {
        agentIds: ctx.user.agentIds,
        email: editorEmailOf(ctx.user),
      }),
    ),

  sendPrompt: operateAgentsProcedure
    .input(artifactSendPromptInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.artifactLibrary.sendPrompt(input, { agentIds: ctx.user.agentIds }),
    ),

  promptChoice: readBoundAgentProcedure
    .input(artifactIdInputSchema)
    .query(({ ctx, input }) =>
      ctx.artifactLibrary.promptChoice(input.id, {
        agentIds: ctx.user.agentIds,
      }),
    ),

  agentPromptChoices: readBoundAgentProcedure
    .input(artifactAgentInputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.artifactLibrary.agentPromptChoices(input.agentId, {
        agentIds: ctx.user.agentIds,
      });
    }),

  setPromptChoice: manageAgentsProcedure
    .input(artifactPromptChoiceInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.artifactLibrary.setPromptChoice(input, {
        agentIds: ctx.user.agentIds,
      }),
    ),
});
