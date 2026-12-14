import { WarningAltFilled } from "@carbon/icons-react";
import type { HarnessCapability } from "agent-runtime-api";
import {
  effectiveSubagentSettings,
  isPlatformSubagentSetting,
} from "agent-runtime-api";
import {
  aliasForProviderType,
  parseQualifiedModel,
  type ProviderPresetType,
  type SessionPair,
} from "api-server-api";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

import { useStore } from "../../../store.js";
import { useProfiles } from "../../profiles/api/queries.js";
import {
  usePickedProfile,
  useSaveAsProfile,
} from "../../profiles/components/save-as-profile.js";
import { shortProviderName } from "../../providers/lib/provider-rows.js";
import {
  useGrantProvider,
  useHarnessCatalog,
  useHarnessCatalogModels,
  useHarnessConfigured,
  useProviderConnections,
  useSessionDefaults,
} from "../api/session-pair.js";
import { keepOpenWhileDialog } from "../hooks/use-connect-on-pick.js";
import { findModel, modelGroups, sameModel } from "../lib/catalog-groups.js";
import {
  harnessDisplayName,
  providerOfModel,
} from "../lib/session-pair-options.js";
import { pairSummary, settingDefaults } from "../lib/session-settings.js";
import {
  pickProfile as profileValues,
  primaryProfileOf,
  settingChanges,
  subagentOf,
} from "../lib/subagent-choice.js";
import { SessionModelPicker } from "./session-model-picker.js";
import { SessionPairTrigger } from "./session-pair-trigger.js";
import { ToolApprovalPicker } from "./tool-approval-picker.js";

interface Props {
  agentId: string;
  sessionId: string | null;
  harness: string;
  provider: string | null;
  model: string | null;
  settings?: Readonly<Record<string, string>>;
  carried: readonly HarnessCapability[];
  routed?: boolean;
  turnRunning?: boolean;
  /** UNIT_BOUNDARY_DESCRIPTION: a model, and the settings changes that come with it when a profile is picked. */
  onChoose: (model: string, settings?: Record<string, string>) => void;
  onConfigure: (settings: Record<string, string>) => void;
  /** UNIT_BOUNDARY_DESCRIPTION: a tool-approval pick, which configures this session and is saved nowhere else. */
  onToolApproval: (settings: Record<string, string>) => void;
  onNewSession: () => void;
  /** UNIT_BOUNDARY_DESCRIPTION: opens the Agent's Providers settings; the chat passes its settings modal. */
  onManageProviders: () => void;
}

export function ModelIndicator({
  agentId,
  sessionId,
  harness,
  provider,
  model,
  settings = {},
  carried,
  routed = false,
  turnRunning = false,
  onChoose,
  onConfigure,
  onToolApproval,
  onNewSession,
  onManageProviders,
}: Props) {
  const navigateToSettings = useStore((s) => s.navigateToSettings);
  const { data: catalog } = useHarnessCatalog();
  const capability = carried.find((h) => h.name === harness);
  const agentApproval = useSessionDefaults(agentId).data?.toolApproval;
  const defaults = settingDefaults(
    capability,
    useHarnessConfigured(agentId, harness),
    model,
  );
  const { granted, owned, loaded } = useProviderConnections(agentId);
  const { grant, pending } = useGrantProvider(agentId);
  const activeProvider = granted.find((p) => p.id === provider);
  const alias = routed
    ? (parseQualifiedModel(model, { claudePrefix: true })?.alias ?? null)
    : null;
  const byAlias = (p: { type: ProviderPresetType }) =>
    aliasForProviderType(p.type) === alias;
  const removed =
    loaded &&
    (routed
      ? alias !== null && !granted.some(byAlias)
      : provider !== null && !activeProvider);
  const removedConnection = removed
    ? routed
      ? owned.find(byAlias)
      : owned.find((p) => p.id === provider)
    : undefined;
  const catalogModels = useHarnessCatalogModels(
    agentId,
    routed ? harness : null,
    { unattached: true },
  );
  const groups = routed
    ? modelGroups(catalogModels.data, catalogModels.granted)
    : [];
  const [open, setOpen] = useState(false);
  const [fromProfile, setFromProfile] = usePickedProfile(
    `${agentId}/${sessionId ?? ""}`,
  );
  const { data: profiles = [] } = useProfiles(agentId);
  /* UNIT_BOUNDARY_DESCRIPTION: a session keeps its harness, so its primary model is offered only the profiles that run on it. */
  const sessionProfiles = profiles.filter((p) => p.harness === harness);
  const current: SessionPair = { harness, provider, model, settings };
  const primary = primaryProfileOf(current, sessionProfiles, capability);
  const saveAs = useSaveAsProfile({
    agentId,
    pair: current,
    providerTemplate: owned.find(
      (p) =>
        p.id === (findModel(groups, model)?.group.connectionId ?? provider),
    )?.templateId,
    subagent: subagentFor(
      current,
      owned.find(
        (p) =>
          p.id ===
          findModel(groups, subagentOf(current)?.model ?? null)?.group
            .connectionId,
      )?.templateId,
    ),
    from: fromProfile,
    capability,
    onSaved: setFromProfile,
  });
  /* UNIT_BOUNDARY_DESCRIPTION: the session's full settings with the one rule settled against its own pair: the platform slot the pair carries and the native keys the harness's own subagents take where the sub-agent model runs on the session's provider. The UI holds the authoritative pair and settings, so it settles a configure patch itself instead of relying on the relay's per-connection state. */
  const settledSettings = (next: SessionPair) => {
    const all = next.settings ?? {};
    if (!routed) return all;
    const slot = Object.fromEntries(
      Object.entries(all).filter(([id]) => isPlatformSubagentSetting(id)),
    );
    if (Object.keys(slot).length === 0) return all;
    const primary = Object.fromEntries(
      Object.entries(all).filter(([id]) => !isPlatformSubagentSetting(id)),
    );
    /* UNIT_BOUNDARY_DESCRIPTION: the session's effective provider is the model's owner-catalog group; a reported provider is trusted only while its own listing offers that model, since a pinned model keeps the old provider in session metadata. */
    const offeredBy = (connectionId: string | null | undefined) =>
      connectionId != null &&
      (groups
        .find((g) => g.connectionId === connectionId)
        ?.models.some((m) => sameModel(m.name, next.model ?? "")) ??
        false);
    const supplied = next.provider ?? provider;
    /* UNIT_BOUNDARY_DESCRIPTION: an unlisted primary model (the catalog is down or the model is gone) still names its provider by its qualified alias among the agent's Connections; without a match compatibility is unknown, so no native key is derived rather than trusting the stale field. */
    const sessionProvider = offeredBy(supplied)
      ? supplied
      : (findModel(groups, next.model ?? null)?.group.connectionId ??
        providerOfModel(next.model ?? null, granted)?.id ??
        null);
    return effectiveSubagentSettings(capability, primary, slot, (name) =>
      groups.some(
        (g) =>
          g.connectionId === sessionProvider &&
          g.models.some((m) => sameModel(m.name, name)),
      ),
    );
  };
  const applyPair = (next: SessionPair) => {
    const changes = settingChanges(settings, settledSettings(next));
    if (next.model !== null && next.model !== model)
      onChoose(next.model, changes);
    else if (Object.keys(changes).length > 0) onConfigure(changes);
  };
  const pickProfile = (profile: (typeof sessionProfiles)[number]) => {
    setFromProfile(profile);
    applyPair(
      profileValues(
        current,
        profile,
        carried.find((h) => h.name === profile.harness),
      ),
    );
  };
  if (!routed)
    return (
      <p
        role="status"
        className="flex items-center gap-1.5 text-sm text-muted-foreground"
      >
        <WarningAltFilled
          size={14}
          className="shrink-0 text-warning"
          aria-hidden
        />
        <span>
          {model
            ? `${model} · Update this agent's image to change models.`
            : "Update this agent's image to change models."}
        </span>
      </p>
    );

  const harnessName = harnessDisplayName(harness, catalog?.harnesses);
  const modelName = pairSummary(model, {
    settings,
    defaults,
    capability,
    provider: (() => {
      const connection = owned.find(
        (p) =>
          p.id === (findModel(groups, model)?.group.connectionId ?? provider),
      );
      return connection ? shortProviderName(connection) : activeProvider?.name;
    })(),
  });

  return (
    <div className="flex min-w-0 items-center gap-3">
      {saveAs.dialog}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <SessionPairTrigger
            testId="session-model-picker"
            harness={harness}
            label={
              harnessName &&
              [modelName, removed ? "Provider removed" : null]
                .filter(Boolean)
                .join(" · ")
            }
          />
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          aria-label="Session harness and model"
          collisionPadding={8}
          onInteractOutside={keepOpenWhileDialog}
          tail={false}
          className="flex max-h-[var(--radix-popover-content-available-height)] w-[368px] flex-col overflow-y-auto px-1 pb-3 text-sm shadow-[0_12px_32px_rgba(0,0,0,0.14)]"
        >
          {removed && (
            <section
              aria-label="Provider removed"
              className="flex flex-col gap-1 px-4 text-muted-foreground"
            >
              <p>
                The provider this session ran on was removed. Pick another
                provider's model below
                {removedConnection ? ", or attach it again." : "."}
              </p>
              {removedConnection && (
                <Button
                  variant="link"
                  size="inline"
                  className="self-start"
                  disabled={pending}
                  onClick={() => void grant(removedConnection.id)}
                >
                  Attach {removedConnection.name} again
                </Button>
              )}
            </section>
          )}
          <SessionModelPicker
            agentId={agentId}
            carried={carried}
            harnesses={[harness]}
            pair={current}
            defaultHarness={harness}
            locked={{ onNewSession }}
            {...(turnRunning && {
              note: "A model picked now applies to the next message.",
            })}
            profiles={profiles}
            profileHarness={harness}
            selectedProfileId={primary?.id ?? null}
            onPickProfile={pickProfile}
            onManageProfiles={() => navigateToSettings("profiles")}
            onEditProfile={(profile) =>
              navigateToSettings("profiles", { profileId: profile.id })
            }
            onLeaveProfiles={() => {
              if (primary) setFromProfile(primary);
            }}
            saveAsProfile={saveAs.row}
            onChoose={applyPair}
            onManageProviders={onManageProviders}
          />
        </PopoverContent>
      </Popover>
      <ToolApprovalPicker
        capability={capability}
        settings={settings}
        agentApproval={agentApproval}
        onChange={onToolApproval}
      />
    </div>
  );
}

/** UNIT_BOUNDARY_DESCRIPTION: the subagent a profile saved here carries, its provider named by the Connection the model runs on; null is "Same as agent". */
function subagentFor(
  pair: SessionPair | null,
  providerTemplate: string | undefined,
): { providerTemplate: string; model: string } | null {
  const model = subagentOf(pair)?.model;
  return model && providerTemplate ? { providerTemplate, model } : null;
}
