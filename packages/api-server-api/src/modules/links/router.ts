import { t } from "../../trpc.js";
import { readBoundAgentProcedure } from "../../auth-procedures.js";

export const linksRouter = t.router({
  all: readBoundAgentProcedure.query(({ ctx }) => ctx.links),
});
