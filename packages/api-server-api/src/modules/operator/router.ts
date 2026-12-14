import { onAgents } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import { operatorStatusSchema } from "./schemas.js";

export const operatorRouter = t.router({
  status: onAgents({ permission: "platform:read" })
    .output(operatorStatusSchema)
    .query(({ ctx }) => ({
      isOperator:
        ctx.caller.principal.kind === "user" && ctx.caller.principal.operator,
    })),
});
