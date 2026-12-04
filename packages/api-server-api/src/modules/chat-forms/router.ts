import { t } from "../../trpc.js";
import {
  onAgent,
  agentTarget,
  checkAgentBinding,
  manageAgentsProcedure,
  readBoundAgentProcedure,
} from "../../auth-procedures.js";
import {
  chatFormPreferencesGetInputSchema,
  chatFormPreferencesSetInputSchema,
} from "./preferences.js";

export const chatFormsRouter = t.router({
  preferences: onAgent(
    readBoundAgentProcedure,
    "view",
    chatFormPreferencesGetInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.chatFormPreferences.get(input.agentId);
  }),

  setPreferences: onAgent(
    manageAgentsProcedure,
    "chatForms",
    chatFormPreferencesSetInputSchema,
    (input) => agentTarget(input.agentId),
  ).mutation(({ ctx, input }) =>
    ctx.chatFormPreferences.set(input.agentId, input.preferences),
  ),
});
