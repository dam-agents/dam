import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { t } from "../../trpc.js";
import type { ApiContext } from "../../context.js";
import {
  onAgent,
  agentTarget,
  checkAgentBinding,
  manageAgentsProcedure,
  readBoundAgentProcedure,
  readOwnerProcedure,
} from "../../auth-procedures.js";
import {
  localSkillSchema,
  skillApplyBatchInputSchema,
  skillContentSchema,
  skillCreateLocalInputSchema,
  skillCreateSourceInputSchema,
  skillDeleteLocalInputSchema,
  skillDeleteSourceInputSchema,
  skillGetContentInputSchema,
  skillInstallInputSchema,
  skillListInputSchema,
  skillListLocalInputSchema,
  skillListResultSchema,
  skillListSourcesInputSchema,
  skillLocalFilesSchema,
  skillPublishInputSchema,
  skillPublishResultSchema,
  skillReadLocalInputSchema,
  skillRefSchema,
  skillRefreshSourceInputSchema,
  skillSchema,
  skillSetApplyInputSchema,
  skillSetApplyResultSchema,
  skillSetCreateInputSchema,
  skillSetDeleteInputSchema,
  skillSetListInputSchema,
  skillSetSchema,
  skillSetSourceHiddenInputSchema,
  skillSourceSchema,
  skillStateInputSchema,
  skillStateOutputSchema,
  skillUninstallInputSchema,
} from "./schemas.js";
import type { SkillListResult } from "./types.js";

async function listSkills(
  ctx: ApiContext,
  input: { sourceId: string; agentId?: string },
): Promise<SkillListResult> {
  if (input.agentId) checkAgentBinding(ctx, input.agentId);
  const src = await ctx.skills.getSource(input.sourceId);
  if (!src) throw new TRPCError({ code: "NOT_FOUND" });
  return ctx.skills.list(input.sourceId, input.agentId);
}

export const skillsRouter = t.router({
  sources: t.router({
    list: onAgent(
      readOwnerProcedure,
      "view",
      skillListSourcesInputSchema,
      (input) => agentTarget(input?.agentId),
    )
      .output(z.array(skillSourceSchema))
      .query(({ ctx, input }) => {
        if (input?.agentId) checkAgentBinding(ctx, input.agentId);
        return ctx.skills.listSources(input?.agentId);
      }),

    create: manageAgentsProcedure
      .input(skillCreateSourceInputSchema)
      .output(skillSourceSchema)
      .mutation(({ ctx, input }) => ctx.skills.createSource(input)),

    delete: manageAgentsProcedure
      .input(skillDeleteSourceInputSchema)
      .mutation(({ ctx, input }) => ctx.skills.deleteSource(input.id)),

    refresh: manageAgentsProcedure
      .input(skillRefreshSourceInputSchema)
      .mutation(({ ctx, input }) => ctx.skills.refreshSource(input.id)),

    setHidden: onAgent(
      manageAgentsProcedure,
      "skills",
      skillSetSourceHiddenInputSchema,
      (input) => agentTarget(input.agentId),
    ).mutation(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.skills.setSourceHidden(input);
    }),
  }),

  list: onAgent(readOwnerProcedure, "view", skillListInputSchema, (input) =>
    agentTarget(input.agentId),
  )
    .output(z.array(skillSchema))
    .query(async ({ ctx, input }) => (await listSkills(ctx, input)).skills),

  listWithScan: onAgent(
    readOwnerProcedure,
    "view",
    skillListInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(skillListResultSchema)
    .query(({ ctx, input }) => listSkills(ctx, input)),

  getSkillContent: onAgent(
    readOwnerProcedure,
    "view",
    skillGetContentInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(skillContentSchema)
    .query(async ({ ctx, input }) => {
      if (input.agentId) checkAgentBinding(ctx, input.agentId);
      return ctx.skills.getSkillContent(
        input.sourceId,
        input.name,
        input.agentId,
      );
    }),

  install: onAgent(
    manageAgentsProcedure,
    "skills",
    skillInstallInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(z.array(skillRefSchema))
    .mutation(({ ctx, input }) => ctx.skills.install(input)),

  uninstall: onAgent(
    manageAgentsProcedure,
    "skills",
    skillUninstallInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(z.array(skillRefSchema))
    .mutation(({ ctx, input }) => ctx.skills.uninstall(input)),

  applyBatch: onAgent(
    manageAgentsProcedure,
    "skills",
    skillApplyBatchInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(z.array(skillRefSchema))
    .mutation(({ ctx, input }) => ctx.skills.applyBatch(input)),

  sets: t.router({
    list: onAgent(
      readOwnerProcedure,
      "view",
      skillSetListInputSchema,
      (input) => agentTarget(input?.agentId),
    )
      .output(z.array(skillSetSchema))
      .query(({ ctx }) => ctx.skills.listSets()),

    create: manageAgentsProcedure
      .input(skillSetCreateInputSchema)
      .output(skillSetSchema)
      .mutation(({ ctx, input }) => ctx.skills.createSet(input)),

    delete: manageAgentsProcedure
      .input(skillSetDeleteInputSchema)
      .mutation(({ ctx, input }) => ctx.skills.deleteSet(input)),

    applyToAgent: onAgent(
      manageAgentsProcedure,
      "skills",
      skillSetApplyInputSchema,
      (input) => agentTarget(input.agentId),
    )
      .output(skillSetApplyResultSchema)
      .mutation(({ ctx, input }) => ctx.skills.applySets(input)),
  }),

  createLocal: onAgent(
    manageAgentsProcedure,
    "skills",
    skillCreateLocalInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(z.array(localSkillSchema))
    .mutation(({ ctx, input }) => ctx.skills.createLocal(input)),

  deleteLocal: onAgent(
    manageAgentsProcedure,
    "skills",
    skillDeleteLocalInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(z.array(localSkillSchema))
    .mutation(({ ctx, input }) => ctx.skills.deleteLocal(input)),

  listLocal: onAgent(
    readBoundAgentProcedure,
    "view",
    skillListLocalInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(z.array(localSkillSchema))
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.skills.listLocal(input.agentId);
    }),

  readLocal: onAgent(
    readBoundAgentProcedure,
    "view",
    skillReadLocalInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(skillLocalFilesSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.skills.readLocal(input);
    }),

  state: onAgent(
    readBoundAgentProcedure,
    "view",
    skillStateInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(skillStateOutputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.skills.getState(input.agentId);
    }),

  publish: onAgent(
    manageAgentsProcedure,
    "skillPublish",
    skillPublishInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(skillPublishResultSchema)
    .mutation(({ ctx, input }) => ctx.skills.publish(input)),
});
