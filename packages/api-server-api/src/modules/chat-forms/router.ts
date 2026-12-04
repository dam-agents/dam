import { t } from "../../trpc.js";
import { actsOnAgent, agentTarget } from "../../auth-procedures.js";
import {
  chatFormPreferencesGetInputSchema,
  chatFormPreferencesSetInputSchema,
} from "./preferences.js";

export const chatFormsRouter = t.router({
  preferences: actsOnAgent({
    needs: "chatForms:read",
    input: chatFormPreferencesGetInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.chatFormPreferences.get(input.agentId);
  }),

  setPreferences: actsOnAgent({
    needs: "chatForms:manage",
    input: chatFormPreferencesSetInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.chatFormPreferences.set(input.agentId, input.preferences),
  ),
});
