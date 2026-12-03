import { t } from "../../trpc.js";
import { readBoundAgentProcedure } from "../../auth-procedures.js";

export const providerStatusRouter = t.router({
  list: readBoundAgentProcedure.query(({ ctx }) => ctx.providerStatus.view()),
});
