import { t } from "../../trpc.js";
import { onAgent, agentRef, onAccount } from "../../access-procedures.js";
import {
  newAgentDefaultSchema,
  profileCreateInputSchema,
  profileIdInputSchema,
  profileListInputSchema,
  profileUpdateInputSchema,
  profileUsageSchema,
  profileViewSchema,
  setNewAgentDefaultInputSchema,
} from "./schemas.js";

export const profilesRouter = t.router({
  list: onAgent({
    permission: "profiles:read",
    input: profileListInputSchema,
    agent: (input) => agentRef(input?.agentId),
  })
    .output(profileViewSchema.array())
    .query(({ ctx, input }) => {
      return ctx.profiles.list(input);
    }),

  usage: onAgent({
    permission: "profiles:read",
    input: profileIdInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(profileUsageSchema)
    .query(({ ctx, input }) => {
      return ctx.profiles.usage(input.id);
    }),

  create: onAccount({ permission: "profiles:manage" })
    .input(profileCreateInputSchema)
    .output(profileViewSchema)
    .mutation(({ ctx, input }) => ctx.profiles.create(input)),

  update: onAccount({ permission: "profiles:manage" })
    .input(profileUpdateInputSchema)
    .output(profileViewSchema)
    .mutation(({ ctx, input }) => ctx.profiles.update(input)),

  newAgentDefault: onAccount({ permission: "profiles:read" })
    .output(newAgentDefaultSchema)
    .query(({ ctx }) => ctx.profiles.newAgentDefault()),

  setNewAgentDefault: onAccount({ permission: "profiles:manage" })
    .input(setNewAgentDefaultInputSchema)
    .mutation(({ ctx, input }) => ctx.profiles.setNewAgentDefault(input)),

  delete: onAccount({ permission: "profiles:manage" })
    .input(profileIdInputSchema)
    .mutation(({ ctx, input }) => ctx.profiles.delete(input.id)),
});
