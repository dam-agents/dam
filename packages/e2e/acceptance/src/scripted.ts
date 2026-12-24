import type { World } from "./world.js";

export const exited = "dam exited";

export const unreachable = "cannot reach server";

/** UNIT_BOUNDARY_DESCRIPTION: a command the mock runs in its machine on every turn with the platform's CLI, as a harness's shell tool does, so the call leaves through the agent's gateway with the agent's own key. Its answer ends with the status the CLI exited with: 0 when the platform did what was asked, anything else when it refused, 5 when the refusal reads as not found. A grant or a new rule restarts the agent's gateway, at a moment the examples cannot see, and a call made while it restarts never reaches the platform: such a call runs again, up to six times, five seconds apart. */
export const onThePlatform = (command: string) =>
  `for try in 1 2 3 4 5 6; do out=$(dam ${command} 2>&1); s=$?; case "$out" in *"${unreachable}"*) sleep 5;; *) break;; esac; done; printf '%s\n' "$out"; echo "${exited} $s"`;

/** UNIT_BOUNDARY_DESCRIPTION: a command the mock runs in another agent's machine over SSH on every turn, as a harness's shell tool does: the link between machines, which opens on a ticket the platform gives the agent's own key. Its answer ends as a platform command's does, with the status SSH exited with: 0 when the command ran there, anything else when no link opened. */
export const inTheMachineOf = (agentId: string, command: string) =>
  `ssh -n -o BatchMode=yes sub-${agentId} '${command}' 2>&1; echo "${exited} $?"`;

/** UNIT_BOUNDARY_DESCRIPTION: the id of the agent a scripted command names: the scripted agent's own when it names itself, else that of an agent an earlier step made. */
export const idOf = (
  world: World,
  named: string,
  scripted: string,
  self: string,
) => (named === scripted ? self : world.agent(named).id);

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** UNIT_BOUNDARY_DESCRIPTION: what the mock runs on every turn to publish an HTML artifact of this title with the platform's CLI, as an agent does: it writes the page to a file and publishes the file as the agent itself. */
export const publishing = (title: string, html = "") =>
  `printf '%s' ${quoted(`<h1>${title}</h1>${html}`)} > /tmp/artifact.html && ${onThePlatform(`artifact create /tmp/artifact.html --title ${quoted(title)} --icon 📄 --json`)}`;
