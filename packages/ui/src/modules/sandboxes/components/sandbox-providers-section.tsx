import { Settings } from "@carbon/icons-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { AddRow } from "@/components/ui/list-section";

import { useStore } from "../../../store.js";
import { useAgent } from "../../agents/api/queries.js";
import { OwnerOnlyNotice } from "../../agents/components/owner-only-notice.js";
import { SubAgentCopyNotice } from "../../agents/components/sub-agent-copy-notice.js";
import { useRemoveFromSubAgents } from "../../agents/hooks/use-remove-from-sub-agents.js";
import { useRootDriver } from "../../agents/hooks/use-root-driver.js";
import { holds, ownerName } from "../../agents/lib/agent-permissions.js";
import { ProviderSpendRow } from "../../providers/components/provider-spend-row.js";
import {
  useGrantProvider,
  useProviderConnections,
} from "../../sessions/api/session-pair.js";
import { DetachProviderMessage } from "../../sessions/components/detach-provider-message.js";
import { useProviderUsage } from "../../sessions/hooks/use-provider-usage.js";
import { RootDriverSpendNote } from "../../spend/components/root-driver-spend-note.js";
import { AgentModelPicker } from "./agent-model-picker.js";
import type { SectionHeaderSlot } from "./sandbox-home-header.js";

export function SandboxProvidersSection({
  agentId,
  header,
}: {
  agentId: string;
  header: SectionHeaderSlot;
}) {
  const navigateToSettings = useStore((s) => s.navigateToSettings);
  const removeFromSubAgents = useRemoveFromSubAgents(agentId);
  const { owned, granted, loaded } = useProviderConnections(agentId);
  const { grant, revoke, pending } = useGrantProvider(agentId);
  const root = useRootDriver(agentId);
  const usage = useProviderUsage(agentId);
  const access = useAgent(agentId)?.access;
  const managesProviders = !access || holds(access, "connections:manage");

  return (
    <div className="flex flex-col gap-3">
      {header()}
      {access && !managesProviders && (
        <OwnerOnlyNotice
          title="Only the owner adds and removes providers."
          testId="providers-owner-only"
        >
          This agent uses {ownerName(access)}&apos;s providers. You can still
          pick the profile it runs on and set its spend limits.
        </OwnerOnlyNotice>
      )}
      {root && <RootDriverSpendNote root={root} />}
      <SubAgentCopyNotice agentId={agentId} section="providers" />
      {loaded && owned.length === 0 && !managesProviders && (
        <EmptyState>This agent has no provider yet.</EmptyState>
      )}
      {loaded && owned.length === 0 && managesProviders && (
        <EmptyState
          action={
            <Button size="sm" onClick={() => navigateToSettings("providers")}>
              Connect a provider
            </Button>
          }
        >
          No providers connected yet. Connect one in Settings to let this agent
          reach a model.
        </EmptyState>
      )}
      <AgentModelPicker agentId={agentId} kind="chat" />
      {owned.length > 0 && (
        <div className="mt-6 flex flex-col gap-3">
          {owned.map((p) => {
            const attached = granted.some((g) => g.id === p.id);
            return (
              <Card key={p.id}>
                <ProviderSpendRow
                  agentId={agentId}
                  provider={p}
                  checked={attached}
                  disabled={pending || !managesProviders}
                  showSpend={attached && root === null}
                  onCheckedChange={(on) =>
                    on
                      ? void grant(p.id)
                      : void removeFromSubAgents({
                          connectionId: p.id,
                          section: "providers",
                          title: `Disconnect ${p.name} from this agent?`,
                          confirmLabel: "Disconnect",
                          alwaysAsk: true,
                          body: (
                            <DetachProviderMessage
                              agentId={agentId}
                              name={p.name}
                              usage={usage(p)}
                            />
                          ),
                        }).then((ok) => ok && revoke(p.id))
                  }
                />
              </Card>
            );
          })}
        </div>
      )}
      {owned.length > 0 && managesProviders && (
        <Card className="overflow-hidden">
          <AddRow onClick={() => navigateToSettings("providers")}>
            <Settings size={16} className="shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-md font-medium text-foreground">
                Manage providers
              </p>
              <p className="mt-0.5 text-sm text-muted-foreground">
                Connect another LLM provider to give this agent more models.
              </p>
            </div>
          </AddRow>
        </Card>
      )}
    </div>
  );
}
