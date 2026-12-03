import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import {
  agentPermission,
  agentTarget,
  checkAgentBinding,
  manageAgentsProcedure,
  operateAgentsProcedure,
  readAgentProcedure,
} from "../../auth-procedures.js";
import { editorEmailOf } from "../agents/editor-email.js";
import type { AgentTarget } from "../agents/permissions.js";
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

function artifactTarget(artifactId: string): AgentTarget {
  return { kind: "artifact", artifactId };
}

export const artifactLibraryRouter = t.router({
  touches: readAgentProcedure
    .input(artifactTouchListInputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.artifactLibrary.listTouches(input);
    }),
  list: readAgentProcedure
    .input(artifactListInputSchema.optional())
    .use(agentPermission("view", (input) => agentTarget(input?.agentId)))
    .query(({ ctx, input }) => ctx.artifactLibrary.list(input)),

  get: readAgentProcedure
    .input(artifactIdInputSchema)
    .use(agentPermission("view", (input) => artifactTarget(input.id)))
    .query(async ({ ctx, input }) => {
      const artifact = await ctx.artifactLibrary.get(input.id);
      if (!artifact) throw new TRPCError({ code: "NOT_FOUND" });
      return artifact;
    }),

  getContent: readAgentProcedure
    .input(artifactContentInputSchema)
    .use(agentPermission("view", (input) => artifactTarget(input.id)))
    .query(async ({ ctx, input }) => {
      const content = await ctx.artifactLibrary.getContent(
        input.id,
        input.version,
      );
      if (!content) throw new TRPCError({ code: "NOT_FOUND" });
      return content;
    }),

  preview: readAgentProcedure
    .input(artifactContentInputSchema)
    .use(agentPermission("view", (input) => artifactTarget(input.id)))
    .query(({ ctx, input }) =>
      ctx.artifactLibrary.getPreviewHtml(input.id, input.version),
    ),

  listVersions: readAgentProcedure
    .input(artifactIdInputSchema)
    .use(agentPermission("view", (input) => artifactTarget(input.id)))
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

  listFolders: readAgentProcedure.query(({ ctx }) =>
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

  folderShareUrl: readAgentProcedure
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

  promptChoice: readAgentProcedure
    .input(artifactIdInputSchema)
    .query(({ ctx, input }) =>
      ctx.artifactLibrary.promptChoice(input.id, {
        agentIds: ctx.user.agentIds,
      }),
    ),

  agentPromptChoices: readAgentProcedure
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
