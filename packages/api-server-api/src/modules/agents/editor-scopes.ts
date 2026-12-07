import { AGENT_OWN_KEY_SCOPES, type Scope } from "../../scopes.js";

/* UNIT_BOUNDARY_DESCRIPTION: The scopes an Agent Editor holds on a Shared Agent: the list the Agent's own key holds on its Agent, and nothing more. An editor is checked against this list by the same `holds` as every other caller. For a scope on it the editor acts as the Agent's owner, on that one Agent; any other scope on that Agent is refused to them. The list is the same for every editor of every Agent; what an owner adds for one Agent's editors is not built yet. */
export const EDITOR_SCOPES: readonly Scope[] = AGENT_OWN_KEY_SCOPES.itself;
