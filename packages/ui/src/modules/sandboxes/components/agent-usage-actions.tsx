import { Chat, Launch, LogoSlack, Tools } from "@carbon/icons-react";
import type { ReactNode } from "react";

import { getBrand } from "@/brand";
import { PromptIcon, TelegramIcon } from "@/components/brand-icons";
import { CopyableCommand } from "@/components/copyable-command";
import { externalLinkProps } from "@/lib/external-link";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { useAgents } from "../../agents/api/queries.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import {
  useDocsUrl,
  useSlackInstallRequestUrl,
} from "../../links/api/queries.js";
import { SlackInstallRequest } from "../../slack/components/slack-install-request.js";
import { cliAgentRef } from "../lib/cli-agent-ref.js";
import { type Action, ActionList } from "./action-list.js";
import { MessengerInstructions } from "./channels/messenger-instructions.js";

function DocLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      {...externalLinkProps}
      className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
    >
      {children} <Launch size={13} />
    </a>
  );
}

export function AgentUsageActions({
  agent,
  showChat = true,
  showConfigure = false,
}: {
  agent: AgentView;
  showChat?: boolean;
  showConfigure?: boolean;
}) {
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const selectAgent = useStore((s) => s.selectAgent);
  const agentsData = useAgents().data;
  const available = agentsData?.availableChannels ?? {};
  const ref = cliAgentRef(agent, agentsData?.list ?? [agent]);
  const slackInstallUrl = useSlackInstallRequestUrl();
  const cliReferenceUrl = useDocsUrl("cliReference");
  const brand = getBrand();
  const cli = holds(agent.access, "sessions:manage");
  const channels = holds(agent.access, "channels:manage");

  const chatActions: Action[] =
    showChat && holds(agent.access, "sessions:manage")
      ? [
          {
            icon: <Chat />,
            kind: "link",
            title: "Chat",
            description: "Chat with the agent in this browser.",
            onClick: () => selectAgent(agent.id),
          },
        ]
      : [];
  const cliActions: Action[] = [
    {
      icon: <PromptIcon />,
      kind: "expand",
      title: "CLI",
      description: "Chat with the agent from your own terminal.",
      content: (
        <div className="flex flex-col gap-2 text-sm text-muted-foreground">
          <p>
            {cliReferenceUrl ? (
              <>
                Follow the{" "}
                <DocLink href={cliReferenceUrl}>CLI quickstart</DocLink> to
                install the {brand.name} CLI and log in.
              </>
            ) : (
              <>Install the {brand.name} CLI and log in.</>
            )}
          </p>
          <p className="mt-1">Start a chat in your terminal:</p>
          <CopyableCommand command={`${brand.short} chat ${ref}`} />
        </div>
      ),
    },
  ];
  const messengerActions: Action[] = [
    ...(available.slack
      ? [
          {
            icon: <LogoSlack />,
            kind: "expand" as const,
            title: "Slack",
            description: agent.restricted
              ? "Talk to it in your own Slack DM."
              : "Mention the agent in a Slack channel or DM it.",
            content: (
              <div className="flex flex-col gap-4">
                <MessengerInstructions
                  messenger="slack"
                  restricted={agent.restricted}
                />
                {slackInstallUrl && (
                  <SlackInstallRequest
                    href={slackInstallUrl}
                    workspaceLabel="Slack workspace"
                  />
                )}
              </div>
            ),
          },
        ]
      : []),
    ...(available.telegram && !agent.restricted
      ? [
          {
            icon: <TelegramIcon />,
            kind: "expand" as const,
            title: "Telegram",
            description: "Message the agent from a Telegram chat.",
            content: <MessengerInstructions messenger="telegram" />,
          },
        ]
      : []),
  ];
  const actions: Action[] = [
    ...chatActions,
    ...(cli ? cliActions : []),
    ...(channels ? messengerActions : []),
    ...(showConfigure
      ? [
          {
            icon: <Tools />,
            kind: "link" as const,
            title: "Configure agent",
            description: "Set LLM providers, skills, connections, and more.",
            onClick: () => openAgentSettings(agent.id),
          },
        ]
      : []),
  ];

  return <ActionList actions={actions} />;
}
