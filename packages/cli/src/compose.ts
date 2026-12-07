import { Command } from "commander";
import { composeAgentModule } from "./modules/agent/compose.js";
import { buildApproveCommand } from "./modules/approval/commands/approve.js";
import { buildDenyCommand } from "./modules/approval/commands/deny.js";
import { buildListCommand as buildApprovalListCommand } from "./modules/approval/commands/list.js";
import { buildShareCommand as buildArtifactShareCommand } from "./modules/artifact/commands/share.js";
import { composeAuthModule } from "./modules/auth/compose.js";
import { createBrowserOpener } from "./modules/auth/index.js";
import { buildBudgetCommand } from "./modules/budget/commands/budget.js";
import { composeChannelModule } from "./modules/channel/compose.js";
import {
  buildSessionsPort,
  composeChatModule,
} from "./modules/chat/compose.js";
import { composeCliModule } from "./modules/cli/compose.js";
import { composeConnectionModule } from "./modules/connection/compose.js";
import { composeEgressModule } from "./modules/egress/compose.js";
import { composeFileModule } from "./modules/file/compose.js";
import { composeImportModule } from "./modules/import/compose.js";
import { composeKitModule } from "./modules/kit/compose.js";
import { createKitService } from "./modules/kit/index.js";
import { composeLoginTestimonialsModule } from "./modules/login-testimonials/index.js";
import { buildMetricsCommand } from "./modules/metrics/commands/show.js";
import { buildFirstResultCommand } from "./modules/onboarding/commands/first-result.js";
import { buildListCommand as buildOutageListCommand } from "./modules/outage/commands/list.js";
import { composeSatelliteModule } from "./modules/satellite/index.js";
import { composeScheduleModule } from "./modules/schedule/compose.js";
import { buildReportCommand as buildSecurityCheckReportCommand } from "./modules/security-check/commands/report.js";
import { createSharingService } from "./modules/sharing/index.js";
import { composeSkillModule } from "./modules/skill/compose.js";
import { buildCeilingCommand } from "./modules/spend/commands/ceiling.js";
import { buildDailyCommand } from "./modules/spend/commands/daily.js";
import { buildLimitCommand } from "./modules/spend/commands/limit.js";
import { buildStatusCommand as buildSpendStatusCommand } from "./modules/spend/commands/status.js";
import { composeSshModule } from "./modules/ssh/compose.js";
import { buildTelemetryCommand } from "./modules/telemetry/commands/telemetry.js";
import { buildListCommand as buildTemplateListCommand } from "./modules/template/commands/list.js";
import { composeTermsModule } from "./modules/terms/compose.js";
import { createTrpcClient } from "./modules/shared/trpc/trpc-client.js";

function group(
  name: string,
  description: string,
  commands: ReadonlyArray<Command | [Command, { isDefault: true }]>,
): Command {
  const parent = new Command(name).description(description);
  for (const entry of commands) {
    if (Array.isArray(entry)) parent.addCommand(entry[0], entry[1]);
    else parent.addCommand(entry);
  }
  return parent;
}

export function compose(): Command {
  const cli = composeCliModule();
  const { compatService, configService } = cli.services;
  const auth = composeAuthModule({ compatService, configService });
  const { tokenProvider } = auth.exports;
  const buildTrpc = (host: string) => createTrpcClient({ host, tokenProvider });
  const sharingService = (host: string) =>
    createSharingService({ trpc: buildTrpc(host) });

  const kitService = (host: string) =>
    createKitService({ trpc: buildTrpc(host) });
  const agent = composeAgentModule({
    buildTrpc,
    tokenProvider,
    configService,
    compatService,
    kitService,
  });
  const base = {
    tokenProvider,
    buildTrpc,
    configService,
    compatService,
    createAgentService: agent.exports.createService,
    createSharingService: sharingService,
  };
  const egress = composeEgressModule(base);
  const connection = composeConnectionModule({
    ...base,
    browserOpener: createBrowserOpener(),
  });
  const spendDeps = {
    ...base,
    createConnectionService: connection.exports.createService,
  };

  const program = new Command();
  program
    .name("dam")
    .description("Command-line client for a Platform deployment")
    .version(cli.cliVersion)
    .enablePositionalOptions();

  const commands: Command[] = [
    ...cli.commands,
    ...auth.commands,
    group("template", "Discover agent templates on the active host", [
      [buildTemplateListCommand(base), { isDefault: true }],
    ]),
    ...composeKitModule({ ...base, createKitService: kitService }).commands,
    ...composeChatModule(base).commands,
    ...agent.commands,
    ...composeImportModule(base).commands,
    ...composeFileModule(base).commands,
    group("artifact", "See and change who can open your artifacts", [
      buildArtifactShareCommand(base),
    ]),
    ...egress.commands,
    group(
      "approval",
      "Action pending approvals — the HITL prompts your Agents are waiting on (see `dam network` for the standing rules)",
      [
        buildApprovalListCommand(base),
        buildApproveCommand(base),
        buildDenyCommand(base),
      ],
    ),
    ...connection.commands,
    ...composeScheduleModule(base).commands,
    ...composeSkillModule(base).commands,
    ...composeSatelliteModule(base).commands,
    ...composeSshModule({
      ...base,
      createEgressService: egress.exports.createService,
    }).commands,
    ...composeChannelModule(base).commands,
    buildMetricsCommand({ ...base, createSessionsPort: buildSessionsPort }),
    group("outage", "Read the model provider outages and your outage alerts", [
      buildOutageListCommand(base),
    ]),
    group(
      "spend",
      "Show the spend that each Agent's gateway measured, set Spend Limits, and, for platform operators, Spend Ceilings",
      [
        buildSpendStatusCommand(spendDeps),
        buildDailyCommand(base),
        buildLimitCommand(spendDeps),
        buildCeilingCommand(base),
      ],
    ),
    buildBudgetCommand(base),
    ...composeLoginTestimonialsModule(base).commands,
    buildTelemetryCommand(base),
    group("onboarding", "Record what the person's onboarding reached", [
      buildFirstResultCommand(base),
    ]),
    group(
      "security-check",
      "Report what a security check of the person's setup found",
      [buildSecurityCheckReportCommand(base)],
    ),
    ...composeTermsModule(base).commands,
  ];

  for (const command of commands) program.addCommand(command);

  return program;
}
