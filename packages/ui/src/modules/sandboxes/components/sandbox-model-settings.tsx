import { useEffect, useRef } from "react";

import { Callout } from "@/components/ui/callout";
import { SectionHeader } from "@/components/ui/list-section";
import { SectionLabel } from "@/components/ui/section-label";

import {
  useApplyHarnessConfig,
  useHarnessConfigStatus,
  useResolvedHarnessConfig,
} from "../../agents/api/harness-config.js";
import { WakeToEditButton } from "../../agents/components/wake-to-edit-button.js";
import { useOperableState } from "../../agents/hooks/use-operable-state.js";
import { ModelSettingsPanel } from "../../sessions/components/model-settings-panel.js";
import {
  OptionField,
  ReadOnlyOptionFace,
} from "../../sessions/components/option-field.js";
import { useHarnessConfigDraft } from "../hooks/use-harness-config-draft.js";

export function SandboxModelSettings({ agentId }: { agentId: string }) {
  const draft = useHarnessConfigDraft(agentId);
  const apply = useApplyHarnessConfig();
  const inFlight = useRef(false);
  useEffect(() => {
    if (!draft.dirty || inFlight.current) return;
    inFlight.current = true;
    apply.mutate(draft.buildInput(agentId), {
      onSuccess: draft.commit,
      onError: draft.discard,
      onSettled: () => {
        inFlight.current = false;
      },
    });
  });
  const { operable, comingUp } = useOperableState(agentId);
  const { data: status, isPending: statusPending } =
    useHarnessConfigStatus(agentId);
  const { origin, hasRun, pending } = useResolvedHarnessConfig(agentId);
  const hasCatalog = !!status?.catalog && status.catalog.options.length > 0;

  if (statusPending || pending) return <ModelSettingsSkeleton />;

  if (!operable && !hasRun) {
    return comingUp ? null : (
      <Fallback agentId={agentId} comingUp={comingUp}>
        This agent hasn&rsquo;t run yet — its model settings are resolved when
        it starts, so there&rsquo;s nothing recorded to show. Start it once and
        this page fills in.
      </Fallback>
    );
  }

  if (!operable && !hasCatalog) {
    return (
      <Fallback agentId={agentId} comingUp={comingUp}>
        Start the agent to load and edit its model settings.
      </Fallback>
    );
  }

  if (!operable && origin === "none") {
    return (
      <Section agentId={agentId} comingUp={comingUp}>
        {status?.catalog?.options.map((group) => (
          <OptionField key={group.id} title={group.name}>
            <ReadOnlyOptionFace label="Unknown" hint="Start agent to view" />
          </OptionField>
        ))}
      </Section>
    );
  }

  if (operable && !hasCatalog && status?.supported === true) {
    return (
      <Fallback agentId={agentId} comingUp={comingUp}>
        Waiting for the agent to report which model settings it offers.
      </Fallback>
    );
  }

  const modelReadOnly = hasRun && !!status && !status.modelRouter;

  return (
    <ModelSettingsPanel
      agentId={agentId}
      draft={draft}
      disabled={!operable || apply.isPending}
      modelReadOnly={modelReadOnly}
      headerAction={
        operable ? undefined : (
          <WakeToEditButton agentId={agentId} comingUp={comingUp} />
        )
      }
    />
  );
}

function ModelSettingsSkeleton() {
  return (
    <section
      className="mb-8"
      aria-busy="true"
      aria-label="Model settings loading"
    >
      <SectionHeader label="Model settings" />
      <Callout>
        <div className="animate-pulse">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="mb-4 last:mb-0">
              <SectionLabel className="mb-1.5 block">
                <span className="inline-block h-[0.7em] w-20 rounded bg-muted align-middle" />
              </SectionLabel>
              <div className="h-10 rounded-md border border-input bg-muted/40" />
            </div>
          ))}
        </div>
      </Callout>
    </section>
  );
}

function Section({
  agentId,
  comingUp,
  children,
}: {
  agentId: string;
  comingUp: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-8">
      <SectionHeader label="Model settings">
        <WakeToEditButton agentId={agentId} comingUp={comingUp} />
      </SectionHeader>
      <Callout>{children}</Callout>
    </section>
  );
}

function Fallback({
  agentId,
  comingUp,
  children,
}: {
  agentId: string;
  comingUp: boolean;
  children: React.ReactNode;
}) {
  return (
    <Section agentId={agentId} comingUp={comingUp}>
      <p className="text-sm text-muted-foreground">{children}</p>
    </Section>
  );
}
