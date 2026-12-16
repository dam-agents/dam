import { Awake, Launch, Locked, UserMultiple } from "@carbon/icons-react";
import type { EnvironmentView } from "api-server-api";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { HintTooltip, Tooltip } from "@/components/ui/tooltip";
import { treeIndent } from "@/components/ui/tree-guide";
import { cn } from "@/lib/utils";

import { useStore } from "../../../store.js";
import { useAgentsList } from "../../agents/api/queries.js";
import { AgentAvatar } from "../../agents/components/avatar/agent-avatar.js";
import { deletionTooltip } from "../../artifacts/lib/format.js";
import {
  appAudience,
  appLifetime,
  environmentStateLabel,
  KEPT,
  KEPT_AWAKE,
  keptAwake,
} from "../lib/environment-list.js";
import { AppMenu } from "./app-menu.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: One Environment as a card of the Artifacts list:
 * its name, which opens its one address in a new tab, and a dot for whether
 * it runs; under it, that it is an App, who may open it, which opens its
 * Share dialog, whether it is a Preview with the time it has left or
 * Published, whether it is kept awake, and its agent where the list spans
 * agents. Several addresses sit on a line under the card, each by name, open
 * until someone folds it with the card's chevron. The menu shares it,
 * publishes a Preview, sets its expiry, renames it, keeps it awake or lets it sleep
 * again, and deletes it. An Environment is never public.
 */
export function EnvironmentRow({
  environment,
  depth,
  showAgent,
  onShare,
  onSetExpiry,
  onRename,
}: {
  environment: EnvironmentView;
  depth: number;
  showAgent: boolean;
  onShare: (environment: EnvironmentView) => void;
  onSetExpiry: (environment: EnvironmentView) => void;
  onRename: (environment: EnvironmentView) => void;
}) {
  const links = environment.endpoints.filter((e) => e.url !== null);
  const several = links.length > 1;
  const [addressesOpen, setAddressesOpen] = useState(true);

  return (
    <div
      className="pt-1 pr-2 pb-1"
      style={{ paddingLeft: treeIndent(depth) }}
      data-testid="environment-row"
      data-environment={environment.name}
    >
      <div className="group rounded-md border border-border bg-card px-3 py-2 transition-colors hover:bg-muted">
        <div className="flex min-w-0 items-center gap-1.5">
          <AppName environment={environment} link={several ? null : links[0]} />
          <StateDot state={environment.state} />
          <div className="ml-auto flex shrink-0 items-center">
            {several && (
              <Tooltip
                content={addressesOpen ? "Hide addresses" : "Show addresses"}
              >
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  aria-expanded={addressesOpen}
                  aria-label={`${addressesOpen ? "Hide" : "Show"} the addresses of ${environment.name}`}
                  data-testid="environment-addresses-toggle"
                  onClick={() => setAddressesOpen((open) => !open)}
                >
                  <DisclosureChevron open={addressesOpen} />
                </Button>
              </Tooltip>
            )}
            <AppMenu
              environment={environment}
              onShare={onShare}
              onSetExpiry={onSetExpiry}
              onRename={onRename}
            />
          </div>
        </div>
        <AppFacts environment={environment} onShare={onShare} />
        {showAgent && (
          <div className="mt-0.5 flex min-w-0 text-xs text-muted-foreground">
            <AgentByline agentId={environment.owningAgentId} />
          </div>
        )}
        {several && addressesOpen && (
          <div
            className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5"
            data-testid="environment-addresses"
          >
            {links.map((endpoint) => (
              <AddressLink
                key={endpoint.name}
                environment={environment}
                endpoint={endpoint}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function AppName({
  environment,
  link,
}: {
  environment: EnvironmentView;
  link: EnvironmentView["endpoints"][number] | null | undefined;
}) {
  if (!link)
    return (
      <span
        title={environment.name}
        className="min-w-0 truncate text-sm font-medium text-foreground"
      >
        {environment.name}
      </span>
    );
  return (
    <Tooltip content={link.url}>
      <a
        href={link.url!}
        target="_blank"
        rel="noreferrer"
        aria-label={`Open ${environment.name}`}
        data-testid="environment-link"
        className="flex min-w-0 items-center gap-1 text-sm font-medium text-foreground transition-colors hover:text-accent"
      >
        <span className="truncate">{environment.name}</span>
        <Launch
          size={12}
          aria-hidden
          className="shrink-0 text-muted-foreground"
        />
      </a>
    </Tooltip>
  );
}

function StateDot({ state }: { state: string }) {
  const label = environmentStateLabel(state);
  return (
    <HintTooltip label={label} content={label} className="shrink-0">
      <span
        aria-hidden
        className={cn(
          "size-2 rounded-full",
          label === "Running" && "bg-success",
          label === "Starting" && "bg-warning",
          label !== "Running" &&
            label !== "Starting" &&
            "bg-muted-foreground/50",
        )}
      />
      <span className="sr-only" data-testid="environment-state">
        {label}
      </span>
    </HintTooltip>
  );
}

function AppFacts({
  environment,
  onShare,
}: {
  environment: EnvironmentView;
  onShare: (environment: EnvironmentView) => void;
}) {
  const audience = appAudience(environment);
  const lifetime = appLifetime(environment.expiresAt);
  const shareLabel = audience.shared
    ? "Shared with people you chose"
    : "Only you and the agent's editors";
  const AudienceIcon = audience.shared ? UserMultiple : Locked;
  return (
    <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      <span>App</span>
      <FactDot />
      <Tooltip content={shareLabel}>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={`Share ${environment.name} — ${shareLabel.toLowerCase()}`}
          onClick={() => onShare(environment)}
          className="inline-flex items-center gap-1 transition-colors hover:text-accent"
        >
          <AudienceIcon size={12} aria-hidden />
          {audience.label}
        </button>
      </Tooltip>
      <FactDot />
      {lifetime.state === "Preview" ? (
        <span
          className="inline-flex items-center gap-1.5 whitespace-nowrap"
          data-testid="environment-preview"
        >
          Preview
          <FactDot />
          <HintTooltip
            label={deletionTooltip(environment.expiresAt)}
            content={deletionTooltip(environment.expiresAt)}
            className={cn(lifetime.soon && "text-warning")}
          >
            {lifetime.left}
          </HintTooltip>
        </span>
      ) : (
        <HintTooltip label={KEPT} content={KEPT} className="whitespace-nowrap">
          Published
        </HintTooltip>
      )}
      {keptAwake(environment) && (
        <>
          <FactDot />
          <HintTooltip
            label={KEPT_AWAKE}
            content={KEPT_AWAKE}
            className="gap-1 whitespace-nowrap"
          >
            <Awake size={12} />
            awake
          </HintTooltip>
        </>
      )}
    </div>
  );
}

function FactDot() {
  return <span aria-hidden>·</span>;
}

function AddressLink({
  environment,
  endpoint,
}: {
  environment: EnvironmentView;
  endpoint: EnvironmentView["endpoints"][number];
}) {
  return (
    <Tooltip content={endpoint.url}>
      <a
        href={endpoint.url!}
        target="_blank"
        rel="noreferrer"
        aria-label={`Open ${endpoint.name} of ${environment.name}`}
        data-testid="environment-link"
        className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs whitespace-nowrap text-muted-foreground transition-colors hover:bg-background hover:text-accent"
      >
        <span>{endpoint.name}</span>
        <Launch size={12} aria-hidden className="shrink-0" />
      </a>
    </Tooltip>
  );
}

function AgentByline({ agentId }: { agentId: string }) {
  const selectAgent = useStore((s) => s.selectAgent);
  const agent = useAgentsList().find((a) => a.id === agentId);
  if (!agent) return null;
  return (
    <Tooltip content={`Open ${agent.name}`}>
      <button
        type="button"
        aria-label={`Open ${agent.name}`}
        onClick={() => selectAgent(agentId)}
        className="inline-flex max-w-full min-w-0 items-center gap-1 text-xs transition-colors hover:text-accent"
      >
        <AgentAvatar
          name={agent.name}
          avatar={agent.avatar}
          size={14}
          className="shrink-0"
        />
        <span className="truncate">{agent.name}</span>
      </button>
    </Tooltip>
  );
}
