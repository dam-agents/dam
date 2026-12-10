import type { World } from "./world.js";

export const exited = "dam exited";

/** UNIT_BOUNDARY_DESCRIPTION: a command the mock runs in its machine on every turn with the platform's CLI, as a harness's shell tool does, so the call leaves through the agent's gateway with the agent's own key. Its answer ends with the status the CLI exited with: 0 when the platform did what was asked, anything else when it refused, 5 when the refusal reads as not found. */
export const onThePlatform = (command: string) =>
  `dam ${command} 2>&1; echo "${exited} $?"`;

/** UNIT_BOUNDARY_DESCRIPTION: the id of the agent a scripted command names: the scripted agent's own when it names itself, else that of an agent an earlier step made. */
export const idOf = (
  world: World,
  named: string,
  scripted: string,
  self: string,
) => (named === scripted ? self : world.agent(named).id);
