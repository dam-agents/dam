import { t } from "../../trpc.js";
import { acrossAgents } from "../../auth-procedures.js";

export const linksRouter = t.router({
  all: acrossAgents({ needs: "platform:read" }).query(({ ctx }) => ctx.links),
});
