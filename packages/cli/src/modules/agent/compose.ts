import { Command } from "commander";
import type { CompatService, ConfigService } from "../cli/index.js";
import type { KitService } from "../kit/index.js";
import type { TokenProvider } from "../auth/index.js";
import type { TrpcClient } from "../shared/trpc/trpc-client.js";
import { buildAvatarsCommand } from "./commands/avatars.js";
import { buildCreateCommand } from "./commands/create.js";
import { buildCreateInteractiveCommand } from "./commands/create-interactive.js";
import { buildDeleteCommand } from "./commands/delete.js";
import { buildDisableCommand } from "./commands/disable.js";
import { buildGetCommand } from "./commands/get.js";
import { buildListCommand } from "./commands/list.js";
import { buildKeptCommand } from "./commands/kept.js";
import { buildModelsCommand } from "./commands/models.js";
import { buildRestartCommand } from "./commands/restart.js";
import { buildUpdateCommand } from "./commands/update.js";
import {
  createAgentService,
  type AgentService,
} from "./services/agent-service.js";

export interface AgentModuleOptions {
  buildTrpc: (host: string) => TrpcClient;
  tokenProvider: TokenProvider;
  configService: ConfigService;
  compatService: CompatService;
  kitService: (host: string) => KitService;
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
  const withKit = { ...shared, createKitService: opts.kitService };

  const parent = new Command("agent").description(
    "Address Agents by name or ID",
  );
  parent.addCommand(buildListCommand(shared), { isDefault: true });
  parent.addCommand(buildKeptCommand(shared));
  parent.addCommand(buildGetCommand(withKit));
  parent.addCommand(buildCreateCommand(withKit));
  parent.addCommand(buildCreateInteractiveCommand(shared));
  parent.addCommand(buildUpdateCommand(shared));
  parent.addCommand(buildAvatarsCommand(shared));
  parent.addCommand(buildModelsCommand(shared));
  parent.addCommand(buildDeleteCommand(shared));
  parent.addCommand(buildRestartCommand(shared));
  parent.addCommand(buildDisableCommand(shared, true));
  parent.addCommand(buildDisableCommand(shared, false));

  return { commands: [parent], exports: { createService } };
}
