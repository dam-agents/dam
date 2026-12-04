import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import {
  acrossAgents,
  actsOnAgent,
  agentTarget,
  onAccount,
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

export const artifactLibraryRouter = t.router({
  touches: actsOnAgent({
    needs: "artifacts:read",
    input: artifactTouchListInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.artifactLibrary.listTouches(input);
  }),
  list: acrossAgents({ needs: "artifacts:read" })
    .input(artifactListInputSchema.optional())
    .query(({ ctx, input }) => ctx.artifactLibrary.list(input)),

  get: acrossAgents({ needs: "artifacts:read" })
    .input(artifactIdInputSchema)
    .query(async ({ ctx, input }) => {
      const artifact = await ctx.artifactLibrary.get(input.id);
      if (!artifact) throw new TRPCError({ code: "NOT_FOUND" });
      return artifact;
    }),

  getContent: acrossAgents({ needs: "artifacts:read" })
    .input(artifactContentInputSchema)
    .query(async ({ ctx, input }) => {
      const content = await ctx.artifactLibrary.getContent(
        input.id,
        input.version,
      );
      if (!content) throw new TRPCError({ code: "NOT_FOUND" });
      return content;
    }),

  preview: acrossAgents({ needs: "artifacts:read" })
    .input(artifactContentInputSchema)
    .query(({ ctx, input }) =>
      ctx.artifactLibrary.getPreviewHtml(input.id, input.version),
    ),

  listVersions: acrossAgents({ needs: "artifacts:read" })
    .input(artifactIdInputSchema)
    .query(({ ctx, input }) => ctx.artifactLibrary.listVersions(input.id)),

  create: onAccount({ needs: "artifacts:manage" })
    .input(artifactCreateInputSchema)
    .mutation(({ ctx, input: { agentId, ...rest } }) =>
      ctx.artifactLibrary.create(rest, {
        author: "user",
        ...(agentId === undefined ? {} : { agentId }),
      }),
    ),

  update: onAccount({ needs: "artifacts:manage" })
    .input(artifactUpdateInputSchema)
    .mutation(({ ctx, input: { id, ...rest } }) =>
      ctx.artifactLibrary.update(id, rest, { user: true }),
    ),

  setSharing: onAccount({ needs: "artifacts:manage" })
    .input(artifactSharingInputSchema)
    .mutation(({ ctx, input: { id, ...rest } }) =>
      ctx.artifactLibrary.setSharing(id, rest),
    ),

  delete: onAccount({ needs: "artifacts:manage" })
    .input(artifactIdInputSchema)
    .mutation(({ ctx, input }) => ctx.artifactLibrary.delete(input.id)),

  createUploadUrl: onAccount({ needs: "artifacts:manage" })
    .input(artifactUploadUrlInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.artifactLibrary.createUploadUrl(input.fileName),
    ),

  listFolders: onAccount({ needs: "artifacts:read" }).query(({ ctx }) =>
    ctx.artifactLibrary.listFolders(),
  ),

  createFolder: onAccount({ needs: "artifacts:manage" })
    .input(folderCreateInputSchema)
    .mutation(({ ctx, input }) => ctx.artifactLibrary.createFolder(input.name)),

  updateFolder: onAccount({ needs: "artifacts:manage" })
    .input(folderUpdateInputSchema)
    .mutation(({ ctx, input: { id, ...rest } }) =>
      ctx.artifactLibrary.updateFolder(id, rest),
    ),

  deleteFolder: onAccount({ needs: "artifacts:manage" })
    .input(folderIdInputSchema)
    .mutation(({ ctx, input }) => ctx.artifactLibrary.deleteFolder(input.id)),

  folderShareUrl: onAccount({ needs: "artifacts:read" })
    .input(folderIdInputSchema)
    .query(({ ctx, input }) => ctx.artifactLibrary.folderShareUrl(input.id)),

  callAgentApi: acrossAgents({ needs: "sessions:manage" })
    .input(artifactCallAgentApiInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.artifactLibrary.callAgentApi(input, {
        agentIds: ctx.user.agentIds,
        email: editorEmailOf(ctx.user),
      }),
    ),

  sendPrompt: acrossAgents({ needs: "sessions:manage" })
    .input(artifactSendPromptInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.artifactLibrary.sendPrompt(input, { agentIds: ctx.user.agentIds }),
    ),

  promptChoice: acrossAgents({ needs: "artifacts:read" })
    .input(artifactIdInputSchema)
    .query(({ ctx, input }) =>
      ctx.artifactLibrary.promptChoice(input.id, {
        agentIds: ctx.user.agentIds,
      }),
    ),

  agentPromptChoices: actsOnAgent({
    needs: "artifacts:read",
    input: artifactAgentInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.artifactLibrary.agentPromptChoices(input.agentId, {
      agentIds: ctx.user.agentIds,
    });
  }),

  setPromptChoice: onAccount({ needs: "artifacts:manage" })
    .input(artifactPromptChoiceInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.artifactLibrary.setPromptChoice(input, {
        agentIds: ctx.user.agentIds,
      }),
    ),
});
