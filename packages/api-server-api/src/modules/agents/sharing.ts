/* UNIT_BOUNDARY_DESCRIPTION: what a person is told when naming an Agent Editor is refused because the Agent acts as its owner on this install: every editor could then act as the owner too, on everything the owner holds. */
export const ACTS_AS_OWNER_NOT_SHARED =
  "This agent acts as you on the platform, so it cannot have Agent Editors: each of them could act as you too. Make it act as itself first: remove the platform connection from the agent and add it again, or run `dam connection scope <connection> --agent <agent> --as-itself`.";

/* UNIT_BOUNDARY_DESCRIPTION: what a person is told when giving an Agent the platform Connection as its owner is refused because the Agent has Agent Editors: each of them could then act as the owner too. */
export const SHARED_NOT_AS_OWNER =
  "This agent has Agent Editors, so it cannot act as you on the platform: each of them could act as you too. Remove its editors on its People page first, or keep it acting as itself.";
