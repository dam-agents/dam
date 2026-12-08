import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { t } from "../../trpc.js";
import type { ApiContext } from "../../context.js";
import { onAgent, agentRef, onAccount } from "../../access-procedures.js";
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
    list: onAgent({
      permission: "skills:read",
      input: skillListSourcesInputSchema,
      agent: (input) => agentRef(input?.agentId),
    })
      .output(z.array(skillSourceSchema))
      .query(({ ctx, input }) => {
        return ctx.skills.listSources(input?.agentId);
      }),

    create: onAccount({ permission: "skills:manage" })
      .input(skillCreateSourceInputSchema)
      .output(skillSourceSchema)
      .mutation(({ ctx, input }) => ctx.skills.createSource(input)),

    delete: onAccount({ permission: "skills:manage" })
      .input(skillDeleteSourceInputSchema)
      .mutation(({ ctx, input }) => ctx.skills.deleteSource(input.id)),

    refresh: onAccount({ permission: "skills:manage" })
      .input(skillRefreshSourceInputSchema)
      .mutation(({ ctx, input }) => ctx.skills.refreshSource(input.id)),

    setHidden: onAgent({
      permission: "skills:manage",
      input: skillSetSourceHiddenInputSchema,
      agent: (input) => agentRef(input.agentId),
    }).mutation(({ ctx, input }) => {
      return ctx.skills.setSourceHidden(input);
    }),
  }),

  list: onAgent({
    permission: "skills:read",
    input: skillListInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(z.array(skillSchema))
    .query(async ({ ctx, input }) => (await listSkills(ctx, input)).skills),

  listWithScan: onAgent({
    permission: "skills:read",
    input: skillListInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(skillListResultSchema)
    .query(({ ctx, input }) => listSkills(ctx, input)),

  getSkillContent: onAgent({
    permission: "skills:read",
    input: skillGetContentInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(skillContentSchema)
    .query(async ({ ctx, input }) => {
      return ctx.skills.getSkillContent(
        input.sourceId,
        input.name,
        input.agentId,
      );
    }),

  install: onAgent({
    permission: "skills:manage",
    input: skillInstallInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(z.array(skillRefSchema))
    .mutation(({ ctx, input }) => ctx.skills.install(input)),

  uninstall: onAgent({
    permission: "skills:manage",
    input: skillUninstallInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(z.array(skillRefSchema))
    .mutation(({ ctx, input }) => ctx.skills.uninstall(input)),

  applyBatch: onAgent({
    permission: "skills:manage",
    input: skillApplyBatchInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(z.array(skillRefSchema))
    .mutation(({ ctx, input }) => ctx.skills.applyBatch(input)),

  sets: t.router({
    list: onAgent({
      permission: "skills:read",
      input: skillSetListInputSchema,
      agent: (input) => agentRef(input?.agentId),
    })
      .output(z.array(skillSetSchema))
      .query(({ ctx }) => ctx.skills.listSets()),

    create: onAccount({ permission: "skills:manage" })
      .input(skillSetCreateInputSchema)
      .output(skillSetSchema)
      .mutation(({ ctx, input }) => ctx.skills.createSet(input)),

    delete: onAccount({ permission: "skills:manage" })
      .input(skillSetDeleteInputSchema)
      .mutation(({ ctx, input }) => ctx.skills.deleteSet(input)),

    applyToAgent: onAgent({
      permission: "skills:manage",
      input: skillSetApplyInputSchema,
      agent: (input) => agentRef(input.agentId),
    })
      .output(skillSetApplyResultSchema)
      .mutation(({ ctx, input }) => ctx.skills.applySets(input)),
  }),

  createLocal: onAgent({
    permission: "skills:manage",
    input: skillCreateLocalInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(z.array(localSkillSchema))
    .mutation(({ ctx, input }) => ctx.skills.createLocal(input)),

  deleteLocal: onAgent({
    permission: "skills:manage",
    input: skillDeleteLocalInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(z.array(localSkillSchema))
    .mutation(({ ctx, input }) => ctx.skills.deleteLocal(input)),

  readLocal: onAgent({
    permission: "skills:read",
    input: skillReadLocalInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(skillLocalFilesSchema)
    .query(({ ctx, input }) => {
      return ctx.skills.readLocal(input);
    }),

  state: onAgent({
    permission: "skills:read",
    input: skillStateInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(skillStateOutputSchema)
    .query(({ ctx, input }) => {
      return ctx.skills.getState(input.agentId);
    }),

  publish: onAgent({
    permission: "skillPublish:manage",
    input: skillPublishInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(skillPublishResultSchema)
    .mutation(({ ctx, input }) => ctx.skills.publish(input)),
});
