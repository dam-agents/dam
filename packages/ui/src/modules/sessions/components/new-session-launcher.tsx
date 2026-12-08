import { Code, Launch, Terminal } from "@carbon/icons-react";
import { type ComponentProps, type ReactNode, useState } from "react";

import { getBrand } from "@/brand";
import { SlackColorIcon, TelegramColorIcon } from "@/components/brand-icons";
import { CopyableCommand } from "@/components/copyable-command";
import { DialogBody, DialogHeader, Modal } from "@/components/modal";
import { externalLinkProps } from "@/lib/external-link";

import type { AgentView } from "../../../types.js";
import { useAgents } from "../../agents/api/queries.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { useDocsUrl } from "../../links/api/queries.js";
import { MessengerBindDialog } from "../../sandboxes/components/channels/messenger-bind-dialog.js";
import type { BindMessenger } from "../../sandboxes/components/channels/messenger-instructions.js";
import { cliAgentRef } from "../../sandboxes/lib/cli-agent-ref.js";
import { TerminalHarnessMenu } from "./terminal-harness-menu.js";

type LocalTarget = "terminal" | "ide";

// UNIT_BOUNDARY_DESCRIPTION: the cards an empty chat offers for starting a session somewhere other than this chat: a web terminal here, the agent from a local terminal or editor, or a Slack channel or Telegram chat. The local ones show the CLI command to copy; the messengers show how to bind the agent. Each card shows only to a person who holds the permission it needs on the agent: terminal:manage for the terminals and editors, channels:manage for the messengers.
export function NewSessionOptions({
  agent,
  onNewTerminal,
}: {
  agent: AgentView;
  onNewTerminal: () => void;
}) {
  const [local, setLocal] = useState<LocalTarget | null>(null);
  const [messenger, setMessenger] = useState<BindMessenger | null>(null);
  const agentsData = useAgents().data;
  const available = agentsData?.availableChannels ?? {};
  const ref = cliAgentRef(agent, agentsData?.list ?? [agent]);
  const terminal = holds(agent.access, "terminal:manage");
  const channels = holds(agent.access, "channels:manage");
  if (!terminal && !(channels && (available.slack || available.telegram)))
    return null;

  return (
    <>
      <div
        className="mt-5 grid w-full max-w-[640px] grid-cols-1 gap-3 sm:grid-cols-2"
        data-testid="new-session-launcher"
      >
        {terminal && (
          <>
            <TerminalHarnessMenu agentId={agent.id} onOpen={onNewTerminal}>
              <LauncherTile
                icon={<Terminal size={18} />}
                title="Web terminal"
                description="Interactive session in this tab"
              />
            </TerminalHarnessMenu>
            <LauncherTile
              icon={<Terminal size={18} />}
              title="CLI and SSH"
              description="Use the agent from your own terminal or over SSH"
              onClick={() => setLocal("terminal")}
            />
            <LauncherTile
              icon={<Code size={18} />}
              title="VS Code and Zed"
              description="Open workspace in your local editor"
              onClick={() => setLocal("ide")}
            />
          </>
        )}
        {channels && available.slack && (
          <LauncherTile
            icon={<SlackColorIcon aria-hidden width={18} height={18} />}
            title="Slack"
            description="Mention the agent in a connected channel"
            onClick={() => setMessenger("slack")}
          />
        )}
        {channels && available.telegram && (
          <LauncherTile
            icon={<TelegramColorIcon aria-hidden width={18} height={18} />}
            title="Telegram"
            description="Message the agent from a Telegram chat"
            onClick={() => setMessenger("telegram")}
          />
        )}
      </div>
      {local && (
        <LocalCommandDialog
          target={local}
          agentName={agent.name}
          agentRef={ref}
          onClose={() => setLocal(null)}
        />
      )}
      {messenger && (
        <MessengerBindDialog
          messenger={messenger}
          onClose={() => setMessenger(null)}
        />
      )}
    </>
  );
}

function LocalCommandDialog({
  target,
  agentName,
  agentRef,
  onClose,
}: {
  target: LocalTarget;
  agentName: string;
  agentRef: string;
  onClose: () => void;
}) {
  const brand = getBrand();
  const cli = brand.short;
  const cliReferenceUrl = useDocsUrl("cliReference");
  return (
    <Modal size="sm" onClose={onClose}>
      <DialogHeader
        title={
          target === "terminal" ? "Open in Terminal" : "Open in VS Code or Zed"
        }
        onClose={onClose}
        subtitle={
          target === "terminal" ? (
            <>
              <code className="font-mono">{cli} chat</code> connects your
              terminal to{" "}
              <strong className="text-foreground">{agentName}</strong>
              's interactive TUI;{" "}
              <code className="font-mono">{cli} ssh connect</code> opens a
              shell.
            </>
          ) : (
            <>
              <code className="font-mono">{cli} ssh connect</code> launches your
              editor against{" "}
              <strong className="text-foreground">{agentName}</strong>'s
              workspace over SSH.
            </>
          )
        }
      />
      <DialogBody className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {cliReferenceUrl ? (
            <>
              Follow the{" "}
              <a
                href={cliReferenceUrl}
                {...externalLinkProps}
                className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
              >
                CLI quickstart <Launch size={13} />
              </a>{" "}
              to install the {brand.name} CLI and log in.
            </>
          ) : (
            <>Install the {brand.name} CLI and log in.</>
          )}
        </p>
        {target === "terminal" ? (
          <>
            <span className="text-sm font-medium text-foreground">
              Open the agent TUI
            </span>
            <CopyableCommand command={`${cli} chat ${agentRef}`} />
            <span className="mt-1 text-sm font-medium text-foreground">
              SSH to the agent
            </span>
            <CopyableCommand command={`${cli} ssh connect ${agentRef}`} />
          </>
        ) : (
          <>
            <span className="text-sm font-medium text-foreground">
              Open in VS Code
            </span>
            <CopyableCommand
              command={`${cli} ssh connect -x code ${agentRef}`}
            />
            <span className="mt-1 text-sm font-medium text-foreground">
              Open in Zed
            </span>
            <CopyableCommand
              command={`${cli} ssh connect -x zed ${agentRef}`}
            />
          </>
        )}
      </DialogBody>
    </Modal>
  );
}

function LauncherTile({
  icon,
  title,
  description,
  ...props
}: {
  icon: ReactNode;
  title: string;
  description: string;
} & ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...props}
      className="flex flex-col items-start gap-3 rounded-lg border border-border bg-background p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex size-9 items-center justify-center rounded-md border border-border text-foreground">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">
          {title}
        </span>
        <span className="mt-0.5 block text-sm text-muted-foreground">
          {description}
        </span>
      </span>
    </button>
  );
}
