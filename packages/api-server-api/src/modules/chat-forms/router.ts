import { t } from "../../trpc.js";
import { onAgent, agentRef } from "../../access-procedures.js";
import {
  chatFormPreferencesGetInputSchema,
  chatFormPreferencesSetInputSchema,
} from "./preferences.js";

export const chatFormsRouter = t.router({
  preferences: onAgent({
    permission: "chatForms:read",
    input: chatFormPreferencesGetInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.chatFormPreferences.get(input.agentId);
  }),

  setPreferences: onAgent({
    permission: "chatForms:manage",
    input: chatFormPreferencesSetInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.chatFormPreferences.set(input.agentId, input.preferences),
  ),
});
