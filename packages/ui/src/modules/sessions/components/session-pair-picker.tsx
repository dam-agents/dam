import { WarningAltFilled } from "@carbon/icons-react";
import type { HarnessCapability } from "agent-runtime-api";
import {
  isNativeSubagentSetting,
  isPlatformSubagentSetting,
  lentSubagentOfProfile,
} from "agent-runtime-api";
import type {
  ProfileWithUsage,
  SessionChoiceReferences,
  SessionChoiceSlots,
  SessionPair,
} from "api-server-api";
import { type ReactNode, useEffect, useState } from "react";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";

import { useStore } from "../../../store.js";
import { useAgent } from "../../agents/api/queries.js";
import { RestrictedModelsNote } from "../../agents/components/restricted-models-note.js";
import { useProfiles } from "../../profiles/api/queries.js";
import {
  usePickedProfile,
  useSaveAsProfile,
} from "../../profiles/components/save-as-profile.js";
import { shortProviderName } from "../../providers/lib/provider-rows.js";
import {
  rememberSessionPair,
  useHarnessCatalog,
  useHarnessCatalogModels,
  useHarnessConfigured,
  useProviderConnections,
  useRememberedPair,
  useSessionDefaults,
} from "../api/session-pair.js";
import { keepOpenWhileDialog } from "../hooks/use-connect-on-pick.js";
import { useNextSessionPair } from "../hooks/use-next-session-pair.js";
import { findModel, modelGroups, sameModel } from "../lib/catalog-groups.js";
import { harnessDisplayName } from "../lib/session-pair-options.js";
import { pairSummary, settingDefaults } from "../lib/session-settings.js";
import {
  heldSubagent,
  pickProfile as profileValues,
  primaryProfileOf,
  subagentOf,
} from "../lib/subagent-choice.js";
import { SessionModelPicker } from "./session-model-picker.js";
import {
  SessionPairRowTrigger,
  SessionPairTrigger,
} from "./session-pair-trigger.js";
import { ToolApprovalPicker } from "./tool-approval-picker.js";

interface CommonProps {
  agentId: string | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onConnectProviders: () => void;
  /** UNIT_BOUNDARY_DESCRIPTION: where Manage providers goes; without it, the Agent's settings modal at Providers. The chat passes its own. */
  onManageProviders?: () => void;
}

type Props = CommonProps &
  (
    | { pending: true; agentHarness: string | undefined }
    | {
        pending?: false;
        carried: readonly HarnessCapability[];
        defaultHarness: string;
        routed?: boolean;
        hasRun?: boolean;
        /** UNIT_BOUNDARY_DESCRIPTION: edits a pick held elsewhere (a profile in Settings, with no agent): every provider the owner holds, and a pick goes to `onChoose`, never to an agent's next session or chat default. `providerName` names a provider the owner does not hold. */
        edit?: {
          pair: SessionPair;
          providerName: string;
          onChoose: (pair: SessionPair) => void;
        };
        /** UNIT_BOUNDARY_DESCRIPTION: the pick a schedule or a channel holds, in the chat default's two slots: the whole picker on those values, and a pick goes to `onChoose` in the chat default's shape, never to the agent's next session or chat default. `placeholder` names what it runs on while neither primary slot is set. */
        target?: {
          slots: SessionChoiceSlots;
          label: string;
          placeholder: string;
          /** UNIT_BOUNDARY_DESCRIPTION: what this pick follows while it holds no model, whose Connection the panel shows and whose model a fresh pick starts on. */
          defaultPair?: SessionPair | null;
          /** UNIT_BOUNDARY_DESCRIPTION: the agent's own default, which this pick follows while neither primary slot is set: a switch on the panel, the values read-only while it is on, and its values copied into the pick when it is switched off. */
          agentDefault?: {
            /** UNIT_BOUNDARY_DESCRIPTION: what the pick follows, a sentence the row card reads under "Use agent default" and the list's first row repeats; with no default set it says so. */
            detail: string;
            harness?: string | undefined;
            pair: SessionPair | null;
            onClear: () => void;
          };
          /** UNIT_BOUNDARY_DESCRIPTION: a destination that keeps the values a run uses and no primary profile reference, as a Channel's or a Schedule's page does. */
          valueOnly?: boolean;
          /** UNIT_BOUNDARY_DESCRIPTION: `pair` is what this destination stores (a profile's values, a slot's own subagent), `references` the slots it stores beside them, and `effective` the values a run shows, with a lent subagent materialized for a destination that keeps only values. False means the write failed. */
          onChoose: (
            pair: SessionPair,
            references: SessionChoiceReferences,
            effective?: SessionPair,
          ) => void | Promise<boolean>;
        };
        /** UNIT_BOUNDARY_DESCRIPTION: a config page has room for the pick as a row card, titled and set apart, where the chat's picker carries its values inline. */
        row?: boolean;
      }
  );

interface SlotReferences {
  profileId: string | null;
  subagentProfileId: string | null;
}

interface PickedReferences extends SlotReferences {
  /* UNIT_BOUNDARY_DESCRIPTION: whether the last pick left the subagent slot to a profile (inherit), gave it values of its own, or cleared it for the harness to pick. Null is the stored slot, untouched. */
  subagentIntent: "inherit" | "own" | "clear" | null;
  ownSubagent: Record<string, string> | null;
}

type PickAction =
  | { kind: "primary" }
  | { kind: "subagent" }
  | { kind: "subagent-clear" }
  | { kind: "profile"; profile: ProfileWithUsage }
  | {
      kind: "references";
      references: {
        profileId?: string | null;
        platformSubagentProfileId?: string | null;
      };
      effective?: SessionPair;
    };

/* UNIT_BOUNDARY_DESCRIPTION: a profile that names no sub-agent keeps the native sub-agent settings it carries as its primary's own, so picking it into a pair never deletes them. */
function withProfileNativeSubagent(
  pair: SessionPair,
  profile: ProfileWithUsage,
): SessionPair {
  const native = Object.fromEntries(
    Object.entries(profile.settings).filter(([id]) =>
      isNativeSubagentSetting(id),
    ),
  );
  return Object.keys(native).length > 0
    ? { ...pair, settings: { ...(pair.settings ?? {}), ...native } }
    : pair;
}

function platformSubagentSettingsOf(
  pair: SessionPair,
): Record<string, string> | null {
  const settings = Object.fromEntries(
    Object.entries(pair.settings ?? {}).filter(([id]) =>
      isPlatformSubagentSetting(id),
    ),
  );
  return Object.keys(settings).length > 0 ? settings : null;
}

/* UNIT_BOUNDARY_DESCRIPTION: the effective pair the UI shows and sends: the primary's settings with the platform keys split off and the platform sub-agent slot beside them, own or lent, as the server's read-back answers it; a slot present means no native key, which only a run's payload derives, while no slot leaves the primary's own native keys as they are. */
function withEffectiveSubagent(
  pair: SessionPair,
  subagent: Record<string, string> | null,
): SessionPair {
  const { settings: _all, ...rest } = pair;
  const primarySettings = Object.fromEntries(
    Object.entries(pair.settings ?? {}).filter(
      ([id]) => !isPlatformSubagentSetting(id),
    ),
  );
  const settings = {
    ...(subagent === null
      ? primarySettings
      : Object.fromEntries(
          Object.entries(primarySettings).filter(
            ([id]) => !isNativeSubagentSetting(id),
          ),
        )),
    ...(subagent ?? {}),
  };
  return Object.keys(settings).length > 0 ? { ...rest, settings } : rest;
}

/* UNIT_BOUNDARY_DESCRIPTION: a stored pair with no sub-agent keys at all, which a profile reference or an inheriting slot stores: the profile lends the platform keys and the native mirror is derived. */
function withoutSubagentSettings(pair: SessionPair): SessionPair {
  const { settings: _all, ...rest } = pair;
  const settings = Object.fromEntries(
    Object.entries(pair.settings ?? {}).filter(
      ([id]) => !isPlatformSubagentSetting(id) && !isNativeSubagentSetting(id),
    ),
  );
  return Object.keys(settings).length > 0 ? { ...rest, settings } : rest;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the harness, model and session settings a new
 * session starts on, or, while the agent's harness list still loads, the pair
 * it expects with a loader in place of the body. Providers are not attached
 * or disconnected here: the Provider row's Manage providers entry leads to
 * the agent's Providers page.
 */
export function SessionPairPicker(props: Props) {
  const { agentId, open, onOpenChange, onConnectProviders } = props;
  const carried = props.pending ? [] : props.carried;
  const routed = props.pending ? false : (props.routed ?? false);
  const edit = props.pending ? undefined : props.edit;
  const target = props.pending ? undefined : props.target;
  const row = props.pending ? false : (props.row ?? false);
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const navigateToSettings = useStore((s) => s.navigateToSettings);
  const { data: catalog } = useHarnessCatalog();
  const picked = useStore((s) =>
    agentId ? (s.nextSessionPair[agentId] ?? null) : null,
  );
  const chosen = edit || target ? null : picked;
  const [fromProfile, setFromProfile] = usePickedProfile(agentId ?? "");
  /* UNIT_BOUNDARY_DESCRIPTION: with no agent, only a target lists profiles: the owner's default for new agents may name one, a profile's own editor may not. */
  const { data: profiles = [] } = useProfiles(
    agentId ?? (target ? undefined : null),
  );
  const setPair = useStore((s) => s.setNextSessionPair);
  const restricted = useAgent(agentId)?.restricted === true && !edit && !target;

  const connections = useProviderConnections(agentId);
  const providers =
    agentId === null
      ? { ...connections, granted: connections.owned }
      : connections;

  const views = catalog?.harnesses ?? [];
  const names = props.pending
    ? [props.agentHarness ?? catalog?.default].filter((h) => h !== undefined)
    : carried.map((h) => h.name);
  const defaultHarness = props.pending
    ? (names[0] ?? "")
    : props.defaultHarness;
  const next = useNextSessionPair(agentId, names, defaultHarness);
  const saved = useSessionDefaults(edit || target ? null : agentId).data;
  const remembered = useRememberedPair(edit || target ? null : agentId);
  /* UNIT_BOUNDARY_DESCRIPTION: the label waits for the agent's providers and its saved default, so it never names a pair that the next answer replaces. */
  const settled =
    !agentId ||
    !!edit ||
    !!target ||
    ((providers.loaded || providers.failed) && !remembered.isPending);
  const valueOnly = target?.valueOnly === true;
  /* UNIT_BOUNDARY_DESCRIPTION: the slots a pick is stored into, kept apart from the values it displays: a stored reference names a profile, and the effective pair is what the pick runs on. A destination that keeps only values never holds a primary reference. */
  const storedReferences: SlotReferences = target
    ? {
        profileId: valueOnly ? null : target.slots.profileId,
        subagentProfileId: target.slots.platformSubagentProfileId,
      }
    : {
        profileId: saved?.chatProfileId ?? null,
        subagentProfileId: saved?.platformSubagentProfileId ?? null,
      };
  /* UNIT_BOUNDARY_DESCRIPTION: the stored slots a draft was built on: a write the parent reflects, a failure, or another screen's change drops the draft so the picker never shows a reference the slots no longer hold. */
  const storedSignature = JSON.stringify([
    agentId,
    target ? target.label : "chat",
    target ? target.slots.profileId : (saved?.chatProfileId ?? null),
    storedReferences.subagentProfileId,
    target
      ? target.slots.platformSubagentSettings
      : (saved?.platformSubagentSettings ?? null),
    valueOnly ? (target?.slots.pair ?? null) : null,
  ]);
  const [draft, setDraft] = useState<{
    references: PickedReferences;
    basedOn: string;
  } | null>(null);
  const storedOwnSubagent = heldSubagent(
    target ? target.slots : saved,
    profiles,
  );
  const storedReferencesValue: PickedReferences = {
    ...storedReferences,
    subagentIntent: null,
    ownSubagent: storedOwnSubagent,
  };
  const references: PickedReferences = edit
    ? {
        profileId: null,
        subagentProfileId: null,
        subagentIntent: null,
        ownSubagent: null,
      }
    : draft?.basedOn === storedSignature
      ? draft.references
      : storedReferencesValue;
  /* UNIT_BOUNDARY_DESCRIPTION: a draft another agent, destination or stored write has left behind is discarded, so switching the mounted picker back never revives it. */
  useEffect(() => {
    if (draft && draft.basedOn !== storedSignature) setDraft(null);
  }, [draft, storedSignature]);
  const referenceProfile =
    profiles.find((p) => p.id === references.profileId) ?? null;
  const lentSubagent = referenceProfile
    ? lentSubagentOfProfile(referenceProfile)
    : null;
  /* UNIT_BOUNDARY_DESCRIPTION: a profile names a provider template, so the panel and a pick from it name the Connection of that template the destination holds, not the first one that lists the model. */
  const targetPrimary = referenceProfile
    ? {
        harness: referenceProfile.harness,
        provider:
          providers.granted.find(
            (p) => p.templateId === referenceProfile.providerTemplate,
          )?.id ?? null,
        model: referenceProfile.model,
        settings: referenceProfile.settings,
      }
    : (target?.slots.pair ?? null);
  const basePair = target
    ? targetPrimary
    : (edit?.pair ??
      next ??
      (props.pending && names[0]
        ? { harness: names[0], provider: null, model: null }
        : null));
  /* UNIT_BOUNDARY_DESCRIPTION: what the body shows for the subagent: the stored slot's own values (or the next session's pick) unasked, the profile's lent values while it inherits, and nothing once the user clears it; the native mirror is derived by the shared rule. */
  const baseOwnSubagent = basePair
    ? platformSubagentSettingsOf(basePair)
    : null;
  const effectiveSubagent =
    references.subagentIntent === "clear"
      ? null
      : references.subagentIntent === "own"
        ? references.ownSubagent
        : references.subagentIntent === "inherit"
          ? lentSubagent
          : (references.ownSubagent ?? baseOwnSubagent ?? lentSubagent);
  const harness =
    (chosen && names.includes(chosen.harness) ? chosen.harness : null) ??
    basePair?.harness ??
    defaultHarness;
  const capability = carried.find((h) => h.name === harness);
  const catalogModels = useHarnessCatalogModels(
    agentId,
    routed ? harness : null,
    { unattached: true },
  );
  const groups = routed
    ? modelGroups(catalogModels.data, catalogModels.granted)
    : [];
  const pair =
    basePair && !edit
      ? references.subagentIntent === "clear"
        ? withoutSubagentSettings(basePair)
        : withEffectiveSubagent(basePair, effectiveSubagent)
      : basePair;
  const settings = pair?.harness === harness ? (pair.settings ?? {}) : {};
  const defaults = settingDefaults(
    capability,
    useHarnessConfigured(agentId, harness),
    pair?.harness === harness ? (pair.model ?? null) : null,
  );
  const settle = (written: void | Promise<boolean>) => {
    if (!written) return;
    void written.then((ok) => {
      if (!ok) setDraft(null);
    });
  };
  /* UNIT_BOUNDARY_DESCRIPTION: the last pick in any chat is what the next chat
   * starts on (D90), and a pick stores the slots from its references while the
   * effective pair, the lent subagent materialized, is what that chat runs on. */
  const choose = (
    chosenPair: SessionPair,
    action: PickAction = { kind: "primary" },
  ) => {
    if (edit) return edit.onChoose(chosenPair);
    const keepDraft = (nextReferences: PickedReferences) => {
      setDraft({ references: nextReferences, basedOn: storedSignature });
      return nextReferences;
    };
    if (action.kind === "references") {
      const nextReferences = keepDraft({
        ...references,
        ...(action.references.profileId !== undefined && {
          profileId: valueOnly ? null : action.references.profileId,
        }),
        ...(action.references.platformSubagentProfileId !== undefined && {
          subagentProfileId: action.references.platformSubagentProfileId,
          subagentIntent:
            action.references.platformSubagentProfileId === null
              ? "inherit"
              : null,
          ownSubagent: null,
        }),
      });
      const forwarded = {
        profileId: nextReferences.profileId,
        ...(action.references.platformSubagentProfileId !== undefined && {
          platformSubagentProfileId: nextReferences.subagentProfileId,
        }),
      };
      const display = action.effective ?? chosenPair;
      if (target)
        return settle(target.onChoose(chosenPair, forwarded, display));
      if (!agentId) return;
      setPair(agentId, display);
      if (routed && chosenPair.model !== null)
        settle(
          rememberSessionPair(
            agentId,
            chosenPair,
            "chat",
            undefined,
            forwarded,
            display,
          ),
        );
      return;
    }

    let nextReferences: PickedReferences;
    let effectivePair = chosenPair;
    let storagePair = chosenPair;
    if (action.kind === "profile") {
      const offered = lentSubagentOfProfile(action.profile);
      const cleaned = withoutSubagentSettings(chosenPair);
      const primary = offered
        ? cleaned
        : withProfileNativeSubagent(cleaned, action.profile);
      effectivePair = withEffectiveSubagent(primary, offered);
      if (valueOnly) {
        nextReferences = {
          profileId: null,
          subagentProfileId: null,
          subagentIntent: "own",
          ownSubagent: offered,
        };
        storagePair = effectivePair;
      } else {
        nextReferences = {
          profileId: action.profile.id,
          subagentProfileId: null,
          subagentIntent: "inherit",
          ownSubagent: null,
        };
        storagePair = withoutSubagentSettings(chosenPair);
      }
    } else if (action.kind === "subagent") {
      const own = platformSubagentSettingsOf(chosenPair);
      nextReferences = {
        ...references,
        subagentProfileId: null,
        subagentIntent: "own",
        ownSubagent: own,
      };
      effectivePair = withEffectiveSubagent(chosenPair, own);
      storagePair = effectivePair;
    } else if (action.kind === "subagent-clear") {
      nextReferences = {
        profileId: null,
        subagentProfileId: null,
        subagentIntent: "clear",
        ownSubagent: null,
      };
      storagePair = withoutSubagentSettings(chosenPair);
    } else if (references.subagentProfileId !== null) {
      nextReferences = { ...references, profileId: null };
      storagePair = withoutSubagentSettings(chosenPair);
    } else if (references.subagentIntent === "clear") {
      nextReferences = { ...references, profileId: null };
    } else {
      /* UNIT_BOUNDARY_DESCRIPTION: a primary change carries no subagent settings of its own, so it keeps the platform slot on screen; the native mirror follows the shared rule and only the stored pair's own native keys survive without one. */
      const preserved =
        platformSubagentSettingsOf(chosenPair) ?? effectiveSubagent;
      nextReferences = {
        profileId: null,
        subagentProfileId: null,
        subagentIntent: preserved === null ? "clear" : "own",
        ownSubagent: preserved,
      };
      effectivePair = withEffectiveSubagent(chosenPair, preserved);
      storagePair = effectivePair;
    }
    keepDraft(nextReferences);
    const forwarded = {
      profileId: nextReferences.profileId,
      platformSubagentProfileId: nextReferences.subagentProfileId,
    };
    if (target)
      return settle(target.onChoose(storagePair, forwarded, effectivePair));
    if (!agentId) return;
    setPair(agentId, effectivePair);
    /* UNIT_BOUNDARY_DESCRIPTION: a harness picked without a model waits for its model; the server keeps no chat default without one. */
    if (routed && effectivePair.model !== null)
      settle(
        rememberSessionPair(
          agentId,
          storagePair,
          "chat",
          undefined,
          forwarded,
          effectivePair,
        ),
      );
  };
  /* UNIT_BOUNDARY_DESCRIPTION: a channel row and a schedule form name a profile, so their rows mark that one; a page keeps no reference, so it marks the profile its values match, as a chat's picker does. */
  const primary =
    target && !target.agentDefault
      ? referenceProfile
      : primaryProfileOf(pair, profiles, capability);
  const saveAs = useSaveAsProfile({
    agentId: agentId ?? null,
    pair,
    providerTemplate: providers.owned.find(
      (p) =>
        p.id ===
        (pair?.provider ??
          findModel(groups, pair?.model ?? null)?.group.connectionId),
    )?.templateId,
    subagent: subagentFor(
      pair,
      providers.owned.find(
        (p) =>
          p.id ===
          findModel(groups, subagentOf(pair)?.model ?? null)?.group
            .connectionId,
      )?.templateId,
    ),
    from: fromProfile,
    capability,
    onSaved: (profile) => {
      setFromProfile(profile);
      if (pair)
        choose(withoutSubagentSettings(pair), {
          kind: "references",
          references: {
            profileId: profile.id,
            platformSubagentProfileId: null,
          },
          effective: pair,
        });
    },
  });
  if (providers.loaded && restricted && providers.granted.length === 0)
    return <NoInternalProviderPrompt onClick={onConnectProviders} />;
  if (providers.loaded && providers.owned.length === 0)
    return <ConnectProvidersPrompt onClick={onConnectProviders} />;

  /* UNIT_BOUNDARY_DESCRIPTION: while the agent starts, the label is the saved model as the started agent will name it, or a loader. A pair with settings waits too, since only the agent's harness list says how they read. */
  if (props.pending) {
    const saved = providers.granted.find((p) => p.id === pair?.provider);
    const known =
      pair?.model && saved && Object.keys(pair.settings ?? {}).length === 0;
    return (
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <SessionPairTrigger
            harness={pair?.harness}
            label={
              known
                ? pairSummary(pair.model, {
                    provider: shortProviderName(saved),
                  })
                : undefined
            }
            aria-busy
          />
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          aria-label="New session harness and model"
          className="w-[340px] p-3 text-sm"
        >
          <span
            role="status"
            className="inline-flex items-center gap-1.5 text-muted-foreground"
          >
            <Spinner size={12} className="text-muted-foreground" />
            Loading models…
          </span>
        </PopoverContent>
      </Popover>
    );
  }

  if (!routed) {
    const booted = props.hasRun ?? carried.length > 0;
    return (
      <p
        role="status"
        className="flex items-center gap-1.5 text-sm text-muted-foreground"
      >
        {booted && (
          <WarningAltFilled
            size={14}
            className="shrink-0 text-warning"
            aria-hidden
          />
        )}
        <span>
          {booted
            ? "Update this agent's image to change models."
            : "Start this agent once to choose a model."}
        </span>
      </p>
    );
  }

  const chipProvider = providers.owned.find(
    (p) =>
      p.id ===
      (findModel(groups, pair?.model ?? null)?.group.connectionId ??
        pair?.provider),
  );
  const label = pair
    ? pairSummary(pair.model, {
        settings,
        defaults,
        capability,
        provider: chipProvider
          ? shortProviderName(chipProvider)
          : edit?.providerName,
      })
    : undefined;
  const manageProviders = () =>
    props.onManageProviders
      ? props.onManageProviders()
      : agentId
        ? openAgentSettings(agentId, "providers")
        : onConnectProviders();
  const agentDefault = target?.agentDefault;
  /* UNIT_BOUNDARY_DESCRIPTION: neither primary slot set is this pick following the agent's default. */
  const following =
    agentDefault !== undefined && referenceProfile === null && pair === null;
  /* UNIT_BOUNDARY_DESCRIPTION: a config page's card reads the pair by its values, never the profile's name, or the default it follows; the profile's name shows only inside the panel. */
  const rowTitle =
    agentDefault && following
      ? "Use agent default"
      : (label ?? target?.placeholder ?? "Choose a model");
  const rowSubtitle =
    agentDefault && following
      ? agentDefault.detail
      : (harnessDisplayName(pair?.harness ?? defaultHarness, views) ?? "");
  const pickProfile = (profile: ProfileWithUsage, connectionId?: string) => {
    setFromProfile(profile);
    const profileCapability = carried.find((h) => h.name === profile.harness);
    const explicitProvider =
      connectionId &&
      groups.some(
        (g) =>
          g.connectionId === connectionId &&
          g.models.some((m) => sameModel(m.name, profile.model)),
      )
        ? connectionId
        : undefined;
    const profileProvider =
      explicitProvider ??
      providers.granted.find((p) => p.templateId === profile.providerTemplate)
        ?.id ??
      findModel(groups, profile.model)?.group.connectionId ??
      connectionId ??
      null;
    const values = {
      ...profileValues(pair, profile, profileCapability),
      provider: profileProvider,
    };
    choose(values, { kind: "profile", profile });
  };

  return (
    <div className="flex min-w-0 items-center gap-3">
      {saveAs.dialog}
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          {row ? (
            <SessionPairRowTrigger
              label={target?.label}
              harness={
                (agentDefault && following
                  ? agentDefault.harness
                  : pair?.harness) ?? defaultHarness
              }
              title={rowTitle}
              subtitle={rowSubtitle}
            />
          ) : (
            <SessionPairTrigger
              harness={pair?.harness}
              label={
                !catalog || !settled
                  ? undefined
                  : pair
                    ? label
                    : (target?.placeholder ?? "Choose a harness and model")
              }
            />
          )}
        </PopoverTrigger>
        <PopoverContent
          side={row ? "bottom" : "top"}
          align="start"
          aria-label={
            target?.label ??
            (edit
              ? "Profile harness and model"
              : "New session harness and model")
          }
          onInteractOutside={keepOpenWhileDialog}
          tail={false}
          className="flex w-[368px] flex-col px-1 pb-3 text-sm shadow-[0_12px_32px_rgba(0,0,0,0.14)]"
        >
          <RestrictedModelsNote agentId={agentId} className="px-3 pt-3" />
          <SessionModelPicker
            agentId={agentId}
            carried={carried}
            harnesses={names}
            pair={pair}
            defaultHarness={defaultHarness}
            defaultPair={target?.defaultPair ?? null}
            profiles={edit ? undefined : profiles}
            selectedProfileId={primary?.id ?? null}
            {...(!edit && {
              onPickProfile: pickProfile,
              onManageProfiles: () => navigateToSettings("profiles"),
              onEditProfile: (profile) =>
                navigateToSettings("profiles", { profileId: profile.id }),
              onLeaveProfiles: () => {
                if (primary) setFromProfile(primary);
              },
              saveAsProfile: saveAs.row,
            })}
            {...(agentDefault && {
              agentDefault: {
                active: following,
                pair: agentDefault.pair,
                onActivate: () => {
                  setDraft(null);
                  agentDefault.onClear();
                },
                onDeactivate: () => {
                  if (agentDefault.pair)
                    choose(agentDefault.pair, {
                      kind: "references",
                      references: { profileId: null },
                    });
                  else
                    choose(
                      {
                        harness: defaultHarness,
                        provider: null,
                        model: null,
                      },
                      {
                        kind: "references",
                        references: { profileId: null },
                      },
                    );
                },
              },
            })}
            onChoose={(next, intent) => choose(next, { kind: intent })}
            onManageProviders={manageProviders}
          />
        </PopoverContent>
      </Popover>
      {pair && !edit && !target && (
        <ToolApprovalPicker
          capability={capability}
          settings={settings}
          agentApproval={saved?.toolApproval}
          onChange={(changes) => {
            if (!agentId) return;
            setPair(agentId, {
              ...pair,
              settings: { ...settings, ...changes },
            });
          }}
        />
      )}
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

export function ConnectProvidersPrompt({ onClick }: { onClick: () => void }) {
  return (
    <ProvidersPrompt onClick={onClick}>
      <span className="underline underline-offset-2">
        Connect an LLM provider
      </span>{" "}
      first.
    </ProvidersPrompt>
  );
}

function NoInternalProviderPrompt({ onClick }: { onClick: () => void }) {
  return (
    <ProvidersPrompt onClick={onClick}>
      <span className="underline underline-offset-2">
        No internal provider attached
      </span>
    </ProvidersPrompt>
  );
}

function ProvidersPrompt({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-1.5 pl-3 text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <WarningAltFilled size={14} className="shrink-0 text-warning" />
      <span>{children}</span>
    </button>
  );
}
