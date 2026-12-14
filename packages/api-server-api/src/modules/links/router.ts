import { t } from "../../trpc.js";
import { onAgents } from "../../access-procedures.js";

export const linksRouter = t.router({
  all: onAgents({ permission: "platform:read" }).query(({ ctx }) => ctx.links),
});
