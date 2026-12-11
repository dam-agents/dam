import {
  type DamHold,
  damHoldWarns,
} from "../../connections/lib/dam-connection.js";
import { type ConnectionList, connectionList } from "./owner-connections.js";

export type LadderRowKey = "you" | "editors" | "agent" | "text";

export interface LadderRow {
  key: LadderRowKey;
  label: string;
  text: string;
  tone: "neutral" | "warning";
  connections: ConnectionList | null;
}

export const LADDER_HEADING = "Who can do what with this agent";
export const LADDER_CAPTION =
  "From most to least. Each row can do everything the rows below it can.";

function withConnections(
  text: string,
  names: readonly string[],
): { text: string; connections: ConnectionList | null } {
  if (names.length === 0) return { text: `${text}.`, connections: null };
  const connections = connectionList(names);
  return { text: `${text}: ${connections.list}.`, connections };
}

/* UNIT_BOUNDARY_DESCRIPTION: who is looking. The owner's view knows the connections the Agent works with and whether the Agent acts as its owner on the platform; an editor's view names neither. */
export type LadderViewer =
  | { viewer: "owner"; dam: DamHold; actingConnections: readonly string[] }
  | { viewer: "editor" };

function agentRow(
  input: LadderViewer,
  brand: string,
): Pick<LadderRow, "text" | "tone"> {
  if (input.viewer === "editor")
    return {
      text: `Uses its connections, and does on ${brand} what its owner lets it.`,
      tone: "neutral",
    };
  if (damHoldWarns(input.dam))
    return {
      text: `Uses its connections. It holds the ${brand} connection as you, so it, and anyone who can put text in front of it, can act as you on ${brand}. That is why it can have no Agent Editors.`,
      tone: "warning",
    };
  return {
    text: `Uses its connections. It never acts as you on ${brand}: it works only on itself and its sub-agents, such as its schedules, skills, artifacts and Environments.`,
    tone: "neutral",
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The People page's ladder: who can do what with
 * an Agent, from most to least, each row able to do everything below it. The
 * owner can do everything. An editor works with the Agent as its owner does:
 * chats with it in every session, the owner's included, changes its files,
 * starts and stops it, and manages its schedules, skills, artifacts and
 * Environments; a chat or a schedule makes the Agent work with its
 * connections. An editor sees its environment variables and channels but
 * changes nothing of what it holds or who reaches it. The Agent does what its
 * connections and its key to the platform allow. Anyone who can put text in
 * front of the Agent can steer it to do the same. The owner's view names the
 * connections the Agent works with, and warns when the Agent acts as its
 * owner on the platform, `unknown` included: such an Agent has no editors, so
 * the warning names who can still steer it. An editor's view says it in
 * general.
 */
export function peopleLadder(input: LadderViewer, brand: string): LadderRow[] {
  const owner = input.viewer === "owner";
  const editors = withConnections(
    `Chat with it in every session, ${owner ? "yours" : "the owner's"} included, and answer what it asks there. Read and change its files, start and stop it, and manage its schedules, skills, artifacts and Environments. See its environment variables and channels, but change none of what it holds or who reaches it: its settings, connections, network and editors. A chat or a schedule makes the agent work, on ${owner ? "your" : "its owner's"} spend limits and with its connections`,
    input.viewer === "owner" ? input.actingConnections : [],
  );
  return [
    {
      key: "you",
      label: owner ? "You" : "Owner",
      text: owner
        ? "Everything. This agent runs with your connections and on your spend limits."
        : "Everything. This agent runs with the owner's connections and on the owner's spend limits.",
      tone: "neutral",
      connections: null,
    },
    { key: "editors", label: "Editors", tone: "neutral", ...editors },
    {
      key: "agent",
      label: "The agent itself",
      connections: null,
      ...agentRow(input, brand),
    },
    {
      key: "text",
      label: "Anyone who can put text in front of it",
      text: "People in a channel it answers, and whoever wrote what it reads: a web page, an issue, a file. They can steer it to do what it can do with its connections.",
      tone: "neutral",
      connections: null,
    },
  ];
}
