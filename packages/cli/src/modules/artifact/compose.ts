import { Command } from "commander";
import type { AgentService } from "../agent/index.js";
import type { TrpcCommandDeps } from "../shared/preflight.js";
import { buildApiCommand } from "./commands/api.js";
import { buildCreateCommand } from "./commands/create.js";
import { buildDataCommands } from "./commands/data.js";
import { buildDeleteCommand } from "./commands/delete.js";
import { buildDownloadCommand } from "./commands/download.js";
import { buildFolderCommands } from "./commands/folder.js";
import { buildGetCommand } from "./commands/get.js";
import { buildListCommand } from "./commands/list.js";
import { buildShareCommand } from "./commands/share.js";
import { buildUpdateCommand } from "./commands/update.js";
import { createFetchTransfer } from "./infrastructure/transfer.js";

function groupOf(name: string, description: string, commands: Command[]) {
  const parent = new Command(name).description(description);
  for (const command of commands) parent.addCommand(command);
  return parent;
}

/* UNIT_BOUNDARY_DESCRIPTION: the `artifact` command: publish, read, download, share and delete artifacts, write an interactive page's data, and manage the owner's folders. Each call acts as the CLI's credential, and the server decides what it reaches. */
export function composeArtifactModule(
  base: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  const deps = { ...base, transfer: createFetchTransfer() };
  const parent = new Command("artifact").description(
    "Publish, read, share and delete artifacts: the work products the library keeps and shares by link",
  );
  parent.addCommand(buildListCommand(deps), { isDefault: true });
  for (const command of [
    buildGetCommand(deps),
    buildDownloadCommand(deps),
    buildCreateCommand(deps),
    buildUpdateCommand(deps),
    buildDeleteCommand(deps),
    buildShareCommand(deps),
    buildApiCommand(deps),
    groupOf(
      "data",
      "Read and write the page data of an interactive page",
      buildDataCommands(deps),
    ),
    groupOf(
      "folder",
      "Manage your artifact folders",
      buildFolderCommands(deps),
    ),
  ])
    parent.addCommand(command);
  return parent;
}
