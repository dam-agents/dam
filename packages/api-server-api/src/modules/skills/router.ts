import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { t } from "../../trpc.js";
import type { ApiContext } from "../../context.js";
import {
  actsOnAgent,
  agentTarget,
  manageAgentsProcedure,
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
  const src = await ctx.skills.getSource(input.sourceId);
  if (!src) throw new TRPCError({ code: "NOT_FOUND" });
  return ctx.skills.list(input.sourceId, input.agentId);
}

export const skillsRouter = t.router({
  sources: t.router({
    list: actsOnAgent({
      needs: "skills:read",
      everyAgent: true,
      input: skillListSourcesInputSchema,
      target: (input) => agentTarget(input?.agentId),
    })
      .output(z.array(skillSourceSchema))
      .query(({ ctx, input }) => {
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

    setHidden: actsOnAgent({
      needs: "skills:manage",
      input: skillSetSourceHiddenInputSchema,
      target: (input) => agentTarget(input.agentId),
    }).mutation(({ ctx, input }) => {
      return ctx.skills.setSourceHidden(input);
    }),
  }),

  list: actsOnAgent({
    needs: "skills:read",
    everyAgent: true,
    input: skillListInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(z.array(skillSchema))
    .query(async ({ ctx, input }) => (await listSkills(ctx, input)).skills),

  listWithScan: actsOnAgent({
    needs: "skills:read",
    everyAgent: true,
    input: skillListInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(skillListResultSchema)
    .query(({ ctx, input }) => listSkills(ctx, input)),

  getSkillContent: actsOnAgent({
    needs: "skills:read",
    everyAgent: true,
    input: skillGetContentInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(skillContentSchema)
    .query(async ({ ctx, input }) => {
      return ctx.skills.getSkillContent(
        input.sourceId,
        input.name,
        input.agentId,
      );
    }),

  install: actsOnAgent({
    needs: "skills:manage",
    input: skillInstallInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(z.array(skillRefSchema))
    .mutation(({ ctx, input }) => ctx.skills.install(input)),

  uninstall: actsOnAgent({
    needs: "skills:manage",
    input: skillUninstallInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(z.array(skillRefSchema))
    .mutation(({ ctx, input }) => ctx.skills.uninstall(input)),

  applyBatch: actsOnAgent({
    needs: "skills:manage",
    input: skillApplyBatchInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(z.array(skillRefSchema))
    .mutation(({ ctx, input }) => ctx.skills.applyBatch(input)),

  sets: t.router({
    list: actsOnAgent({
      needs: "skills:read",
      everyAgent: true,
      input: skillSetListInputSchema,
      target: (input) => agentTarget(input?.agentId),
    })
      .output(z.array(skillSetSchema))
      .query(({ ctx }) => ctx.skills.listSets()),

    create: manageAgentsProcedure
      .input(skillSetCreateInputSchema)
      .output(skillSetSchema)
      .mutation(({ ctx, input }) => ctx.skills.createSet(input)),

    delete: manageAgentsProcedure
      .input(skillSetDeleteInputSchema)
      .mutation(({ ctx, input }) => ctx.skills.deleteSet(input)),

    applyToAgent: actsOnAgent({
      needs: "skills:manage",
      input: skillSetApplyInputSchema,
      target: (input) => agentTarget(input.agentId),
    })
      .output(skillSetApplyResultSchema)
      .mutation(({ ctx, input }) => ctx.skills.applySets(input)),
  }),

  createLocal: actsOnAgent({
    needs: "skills:manage",
    input: skillCreateLocalInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(z.array(localSkillSchema))
    .mutation(({ ctx, input }) => ctx.skills.createLocal(input)),

  deleteLocal: actsOnAgent({
    needs: "skills:manage",
    input: skillDeleteLocalInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(z.array(localSkillSchema))
    .mutation(({ ctx, input }) => ctx.skills.deleteLocal(input)),

  listLocal: actsOnAgent({
    needs: "skills:read",
    input: skillListLocalInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(z.array(localSkillSchema))
    .query(({ ctx, input }) => {
      return ctx.skills.listLocal(input.agentId);
    }),

  readLocal: actsOnAgent({
    needs: "skills:read",
    input: skillReadLocalInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(skillLocalFilesSchema)
    .query(({ ctx, input }) => {
      return ctx.skills.readLocal(input);
    }),

  state: actsOnAgent({
    needs: "skills:read",
    input: skillStateInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(skillStateOutputSchema)
    .query(({ ctx, input }) => {
      return ctx.skills.getState(input.agentId);
    }),

  publish: actsOnAgent({
    needs: "skillPublish:manage",
    input: skillPublishInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(skillPublishResultSchema)
    .mutation(({ ctx, input }) => ctx.skills.publish(input)),
});
