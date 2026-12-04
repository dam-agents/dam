import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { acrossAgents } from "../../auth-procedures.js";
import { templateGetInputSchema } from "./schemas.js";
import type { Template } from "./types.js";

function toView(tmpl: Template) {
  return {
    id: tmpl.id,
    name: tmpl.name,
    aliases: tmpl.spec.aliases,
    image: tmpl.spec.image,
    description: tmpl.spec.description,
    category: tmpl.spec.category ?? "harness",
    harness: tmpl.spec.harness,
    providers: tmpl.spec.providers,
    tags: tmpl.spec.tags,
    docsUrl: tmpl.spec.docsUrl,
    releaseNotesUrl: tmpl.spec.releaseNotesUrl,
    setupNote: tmpl.spec.setupNote,
    experimental: tmpl.spec.experimental ?? false,
  };
}

export const templatesRouter = t.router({
  list: acrossAgents({ needs: "platform:read" }).query(async ({ ctx }) => {
    const templates = await ctx.templates.list();
    return templates.map(toView);
  }),

  harnesses: acrossAgents({ needs: "platform:read" }).query(({ ctx }) => ({
    default: ctx.harnesses.default,
    harnesses: ctx.harnesses.harnesses,
  })),

  get: acrossAgents({ needs: "platform:read" })
    .input(templateGetInputSchema)
    .query(async ({ ctx, input }) => {
      const tmpl = await ctx.templates.get(input.id);
      if (!tmpl) throw new TRPCError({ code: "NOT_FOUND" });
      return toView(tmpl);
    }),
});
