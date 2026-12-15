import { Command } from "commander";
import { composeAgentModule } from "./modules/agent/compose.js";
import { buildApproveCommand } from "./modules/approval/commands/approve.js";
import { buildDenyCommand } from "./modules/approval/commands/deny.js";
import { buildListCommand as buildApprovalListCommand } from "./modules/approval/commands/list.js";
import { composeArtifactModule } from "./modules/artifact/compose.js";
import { composeAuthModule } from "./modules/auth/compose.js";
import { createBrowserOpener } from "./modules/auth/index.js";
import { buildBudgetCommand } from "./modules/budget/commands/budget.js";
import {
  buildBaselineCommand as buildCaseStudyBaselineCommand,
  buildReleasedCommand as buildCaseStudyReleasedCommand,
  buildSubmitCommand as buildCaseStudySubmitCommand,
} from "./modules/case-study/commands/case-study.js";
import { buildCheckCommand as buildChatFormCheckCommand } from "./modules/chat-form/commands/check.js";
import { buildAvailableCommand as buildChannelAvailableCommand } from "./modules/channel/commands/available.js";
import { buildListCommand as buildChannelListCommand } from "./modules/channel/commands/list.js";
import { buildSlackConnectCommand } from "./modules/channel/commands/slack-connect.js";
import { buildSlackDisconnectCommand } from "./modules/channel/commands/slack-disconnect.js";
import {
  buildSlackDmConnectCommand,
  buildSlackDmDisconnectCommand,
  buildSlackDmStatusCommand,
} from "./modules/channel/commands/slack-dm.js";
import { buildTelegramBotCommand } from "./modules/channel/commands/telegram-bot.js";
import {
  sessionsPortBuilder,
  composeChatModule,
} from "./modules/chat/compose.js";
import { composeCliModule } from "./modules/cli/compose.js";
import { buildConnectCommand as buildConnectionConnectCommand } from "./modules/connection/commands/connect.js";
import { buildDefaultCommand as buildConnectionDefaultCommand } from "./modules/connection/commands/default.js";
import { buildDisconnectCommand as buildConnectionDisconnectCommand } from "./modules/connection/commands/disconnect.js";
import { buildGrantCommand as buildConnectionGrantCommand } from "./modules/connection/commands/grant.js";
import { buildListCommand as buildConnectionListCommand } from "./modules/connection/commands/list.js";
import { buildReauthCommand as buildConnectionReauthCommand } from "./modules/connection/commands/reauth.js";
import { buildRevokeCommand as buildConnectionRevokeCommand } from "./modules/connection/commands/revoke.js";
import { buildScopeCommand as buildConnectionScopeCommand } from "./modules/connection/commands/scope.js";
import { buildTemplatesCommand as buildConnectionTemplatesCommand } from "./modules/connection/commands/templates.js";
import { buildTestCommand as buildConnectionTestCommand } from "./modules/connection/commands/test.js";
import { buildToolsCommand as buildConnectionToolsCommand } from "./modules/connection/commands/tools.js";
import { buildUpdateCommand as buildConnectionUpdateCommand } from "./modules/connection/commands/update.js";
import { buildApplyPresetCommand as buildEgressApplyPresetCommand } from "./modules/egress/commands/apply-preset.js";
import { buildCreateCommand as buildEgressCreateCommand } from "./modules/egress/commands/create.js";
import { buildCopyCommand as buildEgressCopyCommand } from "./modules/egress/commands/copy.js";
import { buildListCommand as buildEgressListCommand } from "./modules/egress/commands/list.js";
import { buildPresetCommand as buildEgressPresetCommand } from "./modules/egress/commands/preset.js";
import { buildRevokeCommand as buildEgressRevokeCommand } from "./modules/egress/commands/revoke.js";
import { buildTrustedHostsCommand as buildEgressTrustedHostsCommand } from "./modules/egress/commands/trusted-hosts.js";
import { buildUpdateCommand as buildEgressUpdateCommand } from "./modules/egress/commands/update.js";
import {
  buildProposalStatusCommand as buildEgressProposalStatusCommand,
  buildProposeCommand as buildEgressProposeCommand,
} from "./modules/egress/commands/propose.js";
import {
  buildRequestSecretCommand as buildConnectionRequestSecretCommand,
  buildSecretOptionsCommand as buildConnectionSecretOptionsCommand,
  buildSecretStatusCommand as buildConnectionSecretStatusCommand,
} from "./modules/connection/commands/agent-secret.js";
import { buildFileGetCommand } from "./modules/file/commands/get.js";
import { buildFileListCommand } from "./modules/file/commands/list.js";
import { buildFilePutCommand } from "./modules/file/commands/put.js";
import { buildImportCommand } from "./modules/import/commands/import.js";
import { createBundleBuilder } from "./modules/import/infrastructure/bundle-builder.js";
import { buildApplyCommand as buildKitApplyCommand } from "./modules/kit/commands/apply.js";
import { buildListCommand as buildKitListCommand } from "./modules/kit/commands/list.js";
import { buildShowCommand as buildKitShowCommand } from "./modules/kit/commands/show.js";
import {
  buildCancelUpdateCommand as buildKitCancelUpdateCommand,
  buildOnboardingChecklistCommand as buildKitOnboardingChecklistCommand,
  buildOnboardingCompleteCommand as buildKitOnboardingCompleteCommand,
  buildOnboardingTickCommand as buildKitOnboardingTickCommand,
  buildReportUpdateCommand as buildKitReportUpdateCommand,
} from "./modules/kit/commands/report.js";
import {
  buildRefreshCommand as buildKbRefreshCommand,
  buildStatusCommand as buildKbStatusCommand,
} from "./modules/kb/commands/kb.js";
import {
  buildChangesCommand as buildKitChangesCommand,
  buildSkipCommand as buildKitSkipCommand,
  buildUpdateCommand as buildKitUpdateCommand,
} from "./modules/kit/commands/update.js";
import { buildLoginTestimonialsCommands } from "./modules/login-testimonials/commands/login-testimonials.js";
import { buildMetricsCommand } from "./modules/metrics/commands/show.js";
import { buildFirstResultCommand } from "./modules/onboarding/commands/first-result.js";
import { buildListCommand as buildOutageListCommand } from "./modules/outage/commands/list.js";
import { composeSatelliteModule } from "./modules/satellite/index.js";
import { buildCreateCommand as buildScheduleCreateCommand } from "./modules/schedule/commands/create.js";
import { buildDeleteCommand as buildScheduleDeleteCommand } from "./modules/schedule/commands/delete.js";
import { buildGetCommand as buildScheduleGetCommand } from "./modules/schedule/commands/get.js";
import { buildListCommand as buildScheduleListCommand } from "./modules/schedule/commands/list.js";
import { buildResetSessionCommand as buildScheduleResetSessionCommand } from "./modules/schedule/commands/reset-session.js";
import { buildToggleCommand as buildScheduleToggleCommand } from "./modules/schedule/commands/toggle-command.js";
import { buildUpdateCommand as buildScheduleUpdateCommand } from "./modules/schedule/commands/update.js";
import { buildReportCommand as buildSecurityCheckReportCommand } from "./modules/security-check/commands/report.js";
import { createSharingService } from "./modules/sharing/index.js";
import { buildCatalogCommand as buildSkillCatalogCommand } from "./modules/skill/commands/catalog.js";
import { buildInstallCommand as buildSkillInstallCommand } from "./modules/skill/commands/install.js";
import { buildListCommand as buildSkillListCommand } from "./modules/skill/commands/list.js";
import { buildPublishCommand as buildSkillPublishCommand } from "./modules/skill/commands/publish.js";
import { buildSourceAddCommand as buildSkillSourceAddCommand } from "./modules/skill/commands/source-add.js";
import { buildSourceListCommand as buildSkillSourceListCommand } from "./modules/skill/commands/source-list.js";
import { buildSourceRefreshCommand as buildSkillSourceRefreshCommand } from "./modules/skill/commands/source-refresh.js";
import { buildSourceRemoveCommand as buildSkillSourceRemoveCommand } from "./modules/skill/commands/source-remove.js";
import { buildUninstallCommand as buildSkillUninstallCommand } from "./modules/skill/commands/uninstall.js";
import { buildCeilingCommand } from "./modules/spend/commands/ceiling.js";
import { buildDailyCommand } from "./modules/spend/commands/daily.js";
import { buildLimitCommand } from "./modules/spend/commands/limit.js";
import { buildStatusCommand as buildSpendStatusCommand } from "./modules/spend/commands/status.js";
import { buildTelemetryCommand } from "./modules/telemetry/commands/telemetry.js";
import { buildListCommand as buildTemplateListCommand } from "./modules/template/commands/list.js";
import { buildAcceptCommand as buildTermsAcceptCommand } from "./modules/terms/commands/accept.js";
import { buildShowCommand as buildTermsShowCommand } from "./modules/terms/commands/show.js";
import { buildStatusCommand as buildTermsStatusCommand } from "./modules/terms/commands/status.js";
import { createTrpcClient } from "./modules/shared/trpc/trpc-client.js";
import { buildCreateCommand as buildAppCreateCommand } from "./modules/app/commands/create.js";
import { buildDeleteCommand as buildAppDeleteCommand } from "./modules/app/commands/delete.js";
import { buildListCommand as buildAppListCommand } from "./modules/app/commands/list.js";
import { buildUpdateCommand as buildAppUpdateCommand } from "./modules/app/commands/update.js";
import { buildWakeCommand as buildAppWakeCommand } from "./modules/app/commands/wake.js";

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

  const agent = composeAgentModule({
    buildTrpc,
    configService,
    compatService,
  });
  const base = {
    tokenProvider,
    buildTrpc,
    configService,
    compatService,
    createAgentService: agent.exports.createService,
    createSharingService: sharingService,
  };
  const connectionDeps = {
    ...base,
    browserOpener: createBrowserOpener(),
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
    group(
      "kit",
      "Discover starter kits — proven ways of working an agent is created from or given later — and take their updates",
      [
        [buildKitListCommand(base), { isDefault: true }],
        buildKitShowCommand(base),
        buildKitApplyCommand(base),
        buildKitChangesCommand(base),
        buildKitUpdateCommand(base),
        buildKitSkipCommand(base),
        buildKitReportUpdateCommand(base),
        buildKitCancelUpdateCommand(base),
        group(
          "onboarding",
          "What an agent made from a kit reports of its onboarding, on itself",
          [
            buildKitOnboardingChecklistCommand(base),
            buildKitOnboardingTickCommand(base),
            buildKitOnboardingCompleteCommand(base),
          ],
        ),
      ],
    ),
    ...composeChatModule(base).commands,
    ...agent.commands,
    buildImportCommand({ ...base, bundleBuilder: createBundleBuilder() }),
    group(
      "app",
      "Run Apps: sandboxes an agent creates for people and agents to open at an address of their own, entered with `ssh app-<name>`",
      [
        [buildAppListCommand(base), { isDefault: true }],
        buildAppCreateCommand(base),
        buildAppUpdateCommand(base),
        buildAppWakeCommand(base),
        buildAppDeleteCommand(base),
      ],
    ),
    group("file", "Read, write, and list files in an Agent's workspace", [
      buildFileListCommand(base),
      buildFileGetCommand(base),
      buildFilePutCommand(base),
    ]),
    composeArtifactModule(base),
    group(
      "chat-form",
      "Check an A2UI chat form the way the agent's web chat renders it",
      [buildChatFormCheckCommand(base)],
    ),
    group(
      "case-study",
      "An agent's weekly case study: submit it, read its baseline, and, for an inspector's agent, read the released ones",
      [
        buildCaseStudySubmitCommand(base),
        buildCaseStudyBaselineCommand(base),
        buildCaseStudyReleasedCommand(base),
      ],
    ),
    group(
      "kb",
      "A knowledge base's share: its state, and publishing it again",
      [buildKbStatusCommand(base), buildKbRefreshCommand(base)],
    ),
    group(
      "network",
      "Manage per-Agent network access rules (the pre-approvals that let an Agent reach external hosts)",
      [
        buildEgressListCommand(base),
        buildEgressCreateCommand(base),
        buildEgressUpdateCommand(base),
        buildEgressRevokeCommand(base),
        buildEgressCopyCommand(base),
        buildEgressPresetCommand(base),
        buildEgressApplyPresetCommand(base),
        buildEgressTrustedHostsCommand(base),
        buildEgressProposeCommand(base),
        buildEgressProposalStatusCommand(base),
      ],
    ),
    group(
      "approval",
      "Action pending approvals — the HITL prompts your Agents are waiting on (see `dam network` for the standing rules)",
      [
        buildApprovalListCommand(base),
        buildApproveCommand(base),
        buildDenyCommand(base),
      ],
    ),
    group(
      "connection",
      "Manage OAuth connections and agent connection grants",
      [
        buildConnectionListCommand(base),
        buildConnectionTemplatesCommand(base),
        buildConnectionConnectCommand(connectionDeps),
        buildConnectionDisconnectCommand(base),
        buildConnectionUpdateCommand(connectionDeps),
        buildConnectionTestCommand(base),
        buildConnectionScopeCommand(base),
        buildConnectionToolsCommand(base),
        buildConnectionReauthCommand(connectionDeps),
        buildConnectionGrantCommand(base),
        buildConnectionRevokeCommand(base),
        buildConnectionDefaultCommand(base),
        buildConnectionSecretOptionsCommand(base),
        buildConnectionRequestSecretCommand(base),
        buildConnectionSecretStatusCommand(base),
      ],
    ),
    group(
      "schedule",
      "Manage time-triggered tasks (schedules) attached to an Agent",
      [
        buildScheduleListCommand(base),
        buildScheduleGetCommand(base),
        buildScheduleCreateCommand(base),
        buildScheduleUpdateCommand(base),
        buildScheduleToggleCommand(base, true),
        buildScheduleToggleCommand(base, false),
        buildScheduleDeleteCommand(base),
        buildScheduleResetSessionCommand(base),
      ],
    ),
    group(
      "skill",
      "Browse skill sources and manage the skills installed on an Agent",
      [
        group("source", "Inspect and manage connected skill sources", [
          buildSkillSourceListCommand(base),
          buildSkillSourceAddCommand(base),
          buildSkillSourceRemoveCommand(base),
          buildSkillSourceRefreshCommand(base),
        ]),
        buildSkillCatalogCommand(base),
        buildSkillListCommand(base),
        buildSkillInstallCommand(base),
        buildSkillUninstallCommand(base),
        buildSkillPublishCommand(base),
      ],
    ),
    ...composeSatelliteModule(base).commands,
    group(
      "channel",
      "Manage messenger channel bindings (Telegram chats bind in-chat via the bind command)",
      [
        buildChannelAvailableCommand(base),
        buildChannelListCommand(base),
        group("slack", "Bind or unbind an Agent's Slack channel", [
          buildSlackConnectCommand(base),
          buildSlackDisconnectCommand(base),
        ]),
        group(
          "slack-dm",
          "Pair your Slack account with one of your agents' 1:1 DM with the bot (the DM Bridge)",
          [
            buildSlackDmStatusCommand(base),
            buildSlackDmConnectCommand(base),
            buildSlackDmDisconnectCommand(base),
          ],
        ),
        group(
          "telegram",
          "This host's Telegram bot (a chat binds in Telegram itself, with /bind)",
          [buildTelegramBotCommand(base)],
        ),
      ],
    ),
    buildMetricsCommand({
      ...base,
      createSessionsPort: sessionsPortBuilder(buildTrpc),
    }),
    group("outage", "Read the model provider outages and your outage alerts", [
      buildOutageListCommand(base),
    ]),
    group(
      "spend",
      "Show the spend that each Agent's gateway measured, set Spend Limits, and, for platform operators, Spend Ceilings",
      [
        buildSpendStatusCommand(base),
        buildDailyCommand(base),
        buildLimitCommand(base),
        buildCeilingCommand(base),
      ],
    ),
    buildBudgetCommand(base),
    group(
      "login-testimonials",
      "List, export and import the testimonials the login page shows (platform operators only)",
      buildLoginTestimonialsCommands(base),
    ),
    buildTelemetryCommand(base),
    group("onboarding", "Record what the person's onboarding reached", [
      buildFirstResultCommand(base),
    ]),
    group(
      "security-check",
      "Report what a security check of the person's setup found",
      [buildSecurityCheckReportCommand(base)],
    ),
    group("terms", "View and accept the deployment's Terms of Use", [
      buildTermsShowCommand(base),
      buildTermsStatusCommand(base),
      buildTermsAcceptCommand(base),
    ]),
  ];

  for (const command of commands) program.addCommand(command);

  return program;
}
