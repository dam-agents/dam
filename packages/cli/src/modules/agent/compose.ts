import { Command } from "commander";
import type { CompatService, ConfigService } from "../cli/index.js";
import type { TrpcClient } from "../shared/trpc/trpc-client.js";
import { buildAvatarsCommand } from "./commands/avatars.js";
import { buildCreateCommand } from "./commands/create.js";
import { buildDeleteCommand } from "./commands/delete.js";
import { buildDisableCommand } from "./commands/disable.js";
import { buildGetCommand } from "./commands/get.js";
import { buildListCommand } from "./commands/list.js";
import { buildKeptCommand } from "./commands/kept.js";
import { buildLinkTicketCommand } from "./commands/link-ticket.js";
import { buildModelsCommand } from "./commands/models.js";
import { buildRestartCommand } from "./commands/restart.js";
import { buildSleepCommand } from "./commands/sleep.js";
import { buildUpdateCommand } from "./commands/update.js";
import {
  createAgentService,
  type AgentService,
} from "./services/agent-service.js";

export interface AgentModuleOptions {
  buildTrpc: (host: string) => TrpcClient;
  configService: ConfigService;
  compatService: CompatService;
}

export interface AgentModule {
  commands: ReadonlyArray<Command>;
  exports: { createService: (host: string) => AgentService };
}

export function composeAgentModule(opts: AgentModuleOptions): AgentModule {
  const createService = (host: string): AgentService =>
    createAgentService({ trpc: opts.buildTrpc(host) });

  const shared = {
    compatService: opts.compatService,
    configService: opts.configService,
    buildTrpc: opts.buildTrpc,
    createAgentService: createService,
  };
  const parent = new Command("agent").description(
    "Address Agents by name or ID",
  );
  parent.addCommand(buildListCommand(shared), { isDefault: true });
  parent.addCommand(buildKeptCommand(shared));
  parent.addCommand(buildGetCommand(shared));
  parent.addCommand(buildCreateCommand(shared));
  parent.addCommand(buildUpdateCommand(shared));
  parent.addCommand(buildAvatarsCommand(shared));
  parent.addCommand(buildModelsCommand(shared));
  parent.addCommand(buildDeleteCommand(shared));
  parent.addCommand(buildRestartCommand(shared));
  parent.addCommand(buildSleepCommand(shared, false));
  parent.addCommand(buildSleepCommand(shared, true));
  parent.addCommand(buildLinkTicketCommand(shared));
  parent.addCommand(buildDisableCommand(shared, true));
  parent.addCommand(buildDisableCommand(shared, false));

  return { commands: [parent], exports: { createService } };
}
