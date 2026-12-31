import {
  ArrowLeft,
  Gift,
  Launch,
  Locked,
  WarningAlt,
} from "@carbon/icons-react";
import {
  ChannelType,
  type ConnectionTemplateView,
  type ConnectionView,
  formatEgressRuleInline,
  type GrantScope,
  LINKED_KIT_CATALOG,
  requirementAccepts,
  type StarterKitView,
} from "api-server-api";
import { isAvatarCharacter } from "api-server-api/avatar/svg";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  Modal,
} from "@/components/modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import { SectionLabel } from "@/components/ui/section-label";
import { TextSkeleton } from "@/components/ui/text-skeleton";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { ListSkeleton } from "../../../components/list-skeleton.js";
import { emitToast } from "../../../lib/toast.js";
import { useStore } from "../../../store.js";
import { useAgents } from "../../agents/api/queries.js";
import { CreateRestrictedAgentDialog } from "../../agents/components/create-restricted-agent-dialog.js";
import { EditableIdentity } from "../../agents/components/editable-agent-identity.js";
import { useRestrictedAgents } from "../../agents/hooks/use-restricted-agents.js";
import { defaultAvatar } from "../../agents/lib/default-avatar.js";
import { RESTRICTED_AGENT_INSIDE } from "../../agents/lib/restricted-agent-copy.js";
import {
  useAppConnections,
  useConnectionTemplates,
} from "../../connections/api/queries.js";
import { ConnectionCatalogModal } from "../../connections/components/connection-catalog-modal.js";
import { ConnectionIcon } from "../../connections/components/connection-icon.js";
import { GrantGithubScopeDialog } from "../../connections/components/grant-github-scope-dialog.js";
import { isGrantable } from "../../connections/lib/connection-hierarchy.js";
import { useUnlockedAvatars } from "../../getting-started/hooks/use-unlocked-avatars.js";
import { routeToPath } from "../../platform/lib/routes.js";
import { useSetupForm } from "../../sandboxes/hooks/use-setup-form.js";
import { useApplyStarterKit } from "../api/mutations.js";
import { useStarterKit } from "../api/queries.js";
import { ClampedText } from "../components/clamped-text.js";
import { KitCategoryTag } from "../components/kit-category-tag.js";
import { KitChannelsSection } from "../components/kit-channels-section.js";
import { KitPublisher } from "../components/kit-publisher.js";
import { KitRequirementsList } from "../components/kit-requirements-list.js";
import { KitScheduleCard } from "../components/kit-schedule-card.js";
import {
  EGRESS_PRESET_DETAIL,
  EGRESS_PRESET_LABEL,
  kitEgressPreset,
} from "../lib/catalog-cards.js";
import {
  agreeToReadKit,
  kitLinkSlug,
  kitLinkUrl,
  mayReadKit,
} from "../lib/kit-link.js";
import { kitRunsOn } from "../lib/runs-on.js";
import {
  buildStarterKitApplyInput,
  connectionRequirements,
  describeAccepts,
  heldReview,
  isStarterKitSetupComplete,
  kitPageState,
  preselectedGrants,
  shortKitVersion,
  startupItemCommandLine,
  toggleSkipped,
  withOverride,
} from "../lib/setup.js";

const KIT_MODAL_HEIGHT = "h-[85dvh] md:h-[85vh]";

type TemplateIndex = ReadonlyMap<string, ConnectionTemplateView>;

function acceptedTemplates(
  accepts: readonly string[],
  templates: readonly ConnectionTemplateView[],
): ConnectionTemplateView[] {
  return templates.filter((t) =>
    requirementAccepts({ accepts }, t.id, t.family?.id),
  );
}

interface FamilyTag {
  id: string;
  title: string;
  iconSlug?: string;
}

function connectionFamilyTags(
  requirements: StarterKitView["connections"],
  templates: readonly ConnectionTemplateView[],
): FamilyTag[] {
  const tags = new Map<string, FamilyTag>();
  for (const req of requirements) {
    for (const t of acceptedTemplates(req.accepts, templates)) {
      if (!t.family) continue;
      const tag = tags.get(t.family.id) ?? { ...t.family };
      tag.iconSlug ??= t.iconSlug;
      tags.set(t.family.id, tag);
    }
  }
  return [...tags.values()];
}

function Row({
  icon,
  iconSlug,
  title,
  tag,
  detail,
  code,
  action,
  unavailable = false,
}: {
  icon?: React.ReactNode;
  iconSlug?: string;
  title: string;
  tag?: React.ReactNode;
  detail?: string;
  code?: string;
  action?: React.ReactNode;
  unavailable?: boolean;
}) {
  const tile =
    icon ??
    (iconSlug && (
      <ConnectionIcon
        iconSlug={iconSlug}
        alt=""
        size={16}
        className="text-foreground/80"
      />
    ));
  return (
    <li
      className={cn(
        "flex items-start gap-3 rounded-lg border border-border bg-card px-4 py-3",
        unavailable && "opacity-50",
      )}
    >
      {tile && (
        <div className="flex size-[38px] shrink-0 items-center justify-center rounded-lg border border-border bg-card">
          {tile}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm font-medium text-foreground">{title}</p>
          {tag}
        </div>
        {detail && (
          <ClampedText
            text={detail}
            className="mt-0.5 text-sm text-muted-foreground"
          />
        )}
        {code !== undefined && (
          <pre className="mt-1.5 whitespace-pre-wrap break-all rounded-md bg-muted px-3 py-2 font-mono text-xs text-foreground">
            {code}
          </pre>
        )}
      </div>
      {action}
    </li>
  );
}

function Section({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-6">
      <SectionLabel spaced>{label}</SectionLabel>
      <ul className="flex flex-col gap-2">{children}</ul>
    </section>
  );
}

export function StarterKitDetailView() {
  const catalog = useStore((s) => s.starterKitCatalog);
  const kitId = useStore((s) => s.starterKitId);
  const [, setAgreed] = useState(0);
  if (catalog === LINKED_KIT_CATALOG && kitId !== null && !mayReadKit(kitId))
    return (
      <LinkedKitQuestion
        slug={kitId}
        onAgree={() => {
          agreeToReadKit(kitId);
          setAgreed((n) => n + 1);
        }}
      />
    );
  return <KitPage catalog={catalog} kitId={kitId} />;
}

/* UNIT_BOUNDARY_DESCRIPTION: shown before the kit of a link is read, with the whole name that would be asked for. */
function LinkedKitQuestion({
  slug,
  onAgree,
}: {
  slug: string;
  onAgree: () => void;
}) {
  const setView = useStore((s) => s.setView);
  const close = () => setView("home");
  const known = kitLinkSlug(kitLinkUrl(slug)) !== null;
  return (
    <Modal size="md" onClose={close}>
      <DialogHeader
        title={known ? "Open this starter kit?" : "Starter kit unavailable"}
        onClose={close}
      />
      <DialogBody>
        <p className="text-sm text-muted-foreground">
          {known
            ? "This link names a kit in a GitHub repository. Opening it looks the repository up on GitHub."
            : "This link names no GitHub repository."}
        </p>
        <code
          data-testid="linked-kit-name"
          className="mt-2 block rounded border border-border bg-muted px-2 py-1.5 font-mono text-xs break-all whitespace-pre-wrap text-foreground"
        >
          {known ? kitLinkUrl(slug) : slug}
        </code>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={close}>
            {known ? "Cancel" : "Close"}
          </Button>
          {known && (
            <Button size="sm" onClick={onAgree}>
              Open kit
            </Button>
          )}
        </div>
      </DialogBody>
    </Modal>
  );
}

function KitPage({
  catalog,
  kitId,
}: {
  catalog: string | null;
  kitId: string | null;
}) {
  const kit = useStarterKit(catalog, kitId);
  const held = useRef<{ page: string; kit: StarterKitView } | null>(null);
  held.current = heldReview(held.current, `${catalog}/${kitId}`, kit);
  const reviewed = held.current?.kit;
  const pageState = kitPageState(reviewed, kit);
  const setView = useStore((s) => s.setView);
  const setKitBrowserOpen = useStore((s) => s.setKitBrowserOpen);
  const close = () => setView("home");
  const back = () => {
    close();
    setKitBrowserOpen(true);
  };

  if (pageState === "error") {
    return (
      <KitLoadErrorModal
        linkReason={
          catalog === LINKED_KIT_CATALOG ? (kit.error?.message ?? null) : null
        }
        onRetry={() => void kit.refetch()}
        onClose={close}
        onBack={back}
      />
    );
  }

  return (
    <Modal size="lg" heightClass={KIT_MODAL_HEIGHT} onClose={close}>
      {reviewed === undefined || kitId === null ? (
        <KitDetailSkeleton onClose={close} onBack={back} />
      ) : (
        <KitDetail
          kit={reviewed}
          routeKit={kitId}
          onClose={close}
          onBack={back}
        />
      )}
    </Modal>
  );
}

function KitLoadErrorModal({
  linkReason,
  onRetry,
  onClose,
  onBack,
}: {
  linkReason: string | null;
  onRetry: () => void;
  onClose: () => void;
  onBack: () => void;
}) {
  return (
    <Modal size="md" onClose={onClose}>
      <DialogHeader title="Starter kit unavailable" onClose={onClose} />
      <DialogBody>
        <Callout tone="danger">
          <p className="text-sm text-foreground">
            {linkReason !== null
              ? `Couldn't use the kit at this link: ${linkReason}`
              : "Couldn't load this starter kit. It may have been removed from the catalog, or the catalog is unreachable."}
          </p>
          <div className="mt-2 flex gap-2">
            <Button variant="outline" size="sm" onClick={onRetry}>
              Retry
            </Button>
            <Button variant="ghost" size="sm" onClick={onBack}>
              All kits
            </Button>
          </div>
        </Callout>
      </DialogBody>
    </Modal>
  );
}

function KitDetailSkeleton({
  onClose,
  onBack,
}: {
  onClose: () => void;
  onBack: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DialogHeader
        title={<TextSkeleton width={240} />}
        subtitle={<TextSkeleton width="80%" tone="muted" />}
        onClose={onClose}
      >
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <TextSkeleton width={24} className="h-6" />
          <TextSkeleton width={72} className="h-5" />
          <TextSkeleton width={56} className="h-5" />
        </div>
      </DialogHeader>
      <DialogBody>
        <ListSkeleton rows={4} rowHeight={72} />
      </DialogBody>
      <DialogFooter className="justify-between">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft size={16} /> Back
        </Button>
        <TextSkeleton width={260} className="h-10" />
      </DialogFooter>
    </div>
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A kit from a link is in no catalog, so nobody on
 * this platform reviewed it; the notice says so above everything the kit sets
 * up, and names the repository and the commit the agent is created from. For
 * such a kit the modal also lists its install command and environment, which
 * a catalog kit's review already covered.
 */
function LinkedKitNotice({
  kit,
  link,
}: {
  kit: StarterKitView;
  link: { url: string };
}) {
  return (
    <Callout
      tone="warning"
      size="sm"
      className="mb-6 flex gap-2.5"
      data-testid="linked-kit-notice"
    >
      <WarningAlt size={16} className="mt-px shrink-0 text-warning-fg" />
      <div className="min-w-0 text-sm leading-snug">
        <p className="font-semibold text-warning-fg">
          This kit is not in a catalog
        </p>
        <p className="mt-0.5 text-muted-foreground">
          Nobody on this platform reviewed it. Check what it sets up below
          before you create the agent: it is created from{" "}
          <a
            href={`${link.url}/tree/${kit.version}`}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-foreground underline underline-offset-2"
          >
            {link.url.replace("https://github.com/", "")}@
            {shortKitVersion(kit.version)}
          </a>
          .
        </p>
      </div>
    </Callout>
  );
}

function repositoryHint(seed: { ref?: string; commit?: string }): string {
  const at = [seed.ref, seed.commit && shortKitVersion(seed.commit)]
    .filter(Boolean)
    .join(" · ");
  return at ? `Open repository (${at})` : "Open repository";
}

function KitDetail({
  kit,
  routeKit,
  onClose,
  onBack,
}: {
  kit: StarterKitView;
  routeKit: string;
  onClose: () => void;
  onBack: () => void;
}) {
  const selectAgent = useStore((s) => s.selectAgent);
  const templates = useConnectionTemplates();
  const connections = useAppConnections();
  const agentsData = useAgents().data;
  const agents = agentsData?.list;
  const availableChannels = agentsData?.availableChannels ?? {};
  const offersChannels = !!(
    availableChannels[ChannelType.Slack] ||
    availableChannels[ChannelType.Telegram]
  );
  const apply = useApplyStarterKit();
  const returnPath = routeToPath({
    view: "starter-kit",
    catalog: kit.catalog,
    kit: routeKit,
  });
  const {
    form,
    update,
    toggleConnection,
    reset,
    signedInParentId,
    clearSignedIn,
  } = useSetupForm("starter-kit", {
    namePrefix: kit.id,
    returnPath,
    scope: `${kit.catalog}/${routeKit}`,
  });
  const [invalidSchedules, setInvalidSchedules] = useState<readonly string[]>(
    [],
  );
  const restrictedOffered = useRestrictedAgents();
  const restrictedAllowed = kitEgressPreset(kit) !== "all";
  const restricted = restrictedOffered && restrictedAllowed && form.restricted;
  const [confirmingRestricted, setConfirmingRestricted] = useState(false);
  const [connectAccepts, setConnectAccepts] = useState<
    readonly string[] | null
  >(null);

  const templateById: TemplateIndex = useMemo(
    () => new Map((templates.data ?? []).map((t) => [t.id, t])),
    [templates.data],
  );
  /* UNIT_BOUNDARY_DESCRIPTION: what the setup may hold: every Connection that is added as it is, and a GitHub sign-in or installation only once the owner chose what the new Agent reaches through it. An account with no such choice is left out, also of the Agent the setup creates, so it is never granted without one. */
  const owned = useMemo(
    () =>
      (connections.data ?? []).filter(
        (c) => isGrantable(c) || c.id in form.connectionScopes,
      ),
    [connections.data, form.connectionScopes],
  );
  const chooseScope = useMemo(
    () => ({
      agentName: form.name.trim() || "the new agent",
      onChoose: (connection: ConnectionView, scope: GrantScope | null) =>
        update({
          connectionScopes: {
            ...form.connectionScopes,
            [connection.id]: scope,
          },
        }),
    }),
    [form.name, form.connectionScopes, update],
  );
  const signedInAccount = (connections.data ?? []).find(
    (c) => c.id === signedInParentId && c.isParent,
  );
  const grantedIds = useMemo(
    () => new Set(form.connectionIds),
    [form.connectionIds],
  );

  const preselected = useRef(false);
  useEffect(() => {
    if (preselected.current) return;
    if (connections.data === undefined || templates.data === undefined) return;
    preselected.current = true;
    for (const id of preselectedGrants(
      kit,
      owned,
      form.connectionIds,
      templateById,
    ))
      toggleConnection(id, true);
  }, [
    kit,
    connections.data,
    owned,
    templates.data,
    templateById,
    form.connectionIds,
    toggleConnection,
  ]);

  const canCreate =
    agents !== undefined &&
    !apply.isPending &&
    !invalidSchedules.some((n) => !form.skippedSchedules.includes(n)) &&
    isStarterKitSetupComplete(kit, form, owned, templateById);

  const unlocked = useUnlockedAvatars();
  const kitAvatar = isAvatarCharacter(kit.avatar) ? kit.avatar : undefined;
  const avatar = useMemo(
    () =>
      form.avatar ??
      kitAvatar ??
      defaultAvatar(form.name, unlocked, agents ?? []),
    [form.avatar, kitAvatar, form.name, unlocked, agents],
  );

  const create = async () => {
    if (!canCreate) return;
    try {
      const input = buildStarterKitApplyInput(kit, form, owned, templateById);
      const chosen = new Set(owned.map((c) => c.id));
      const scopes = Object.fromEntries(
        Object.entries(form.connectionScopes).flatMap(([id, scope]) =>
          scope !== null && chosen.has(id) ? [[id, scope] as const] : [],
        ),
      );
      const result = await apply.mutateAsync({
        ...input,
        connectionIds: input.connectionIds.filter((id) => chosen.has(id)),
        ...(Object.keys(scopes).length > 0 ? { connectionScopes: scopes } : {}),
        avatar,
        ...(restricted ? { restricted: true } : {}),
      });
      reset();
      const skipped = result.skills?.skipped.length ?? 0;
      if (result.skillsError) {
        emitToast({
          kind: "error",
          message: `Agent created, but its external skills could not be installed: ${result.skillsError}`,
        });
      } else if (skipped > 0) {
        emitToast({
          kind: "warning",
          message: `Agent created; ${skipped} external skill${skipped === 1 ? "" : "s"} could not be installed — see the Skills panel.`,
        });
      }
      selectAgent(result.agent.id);
    } catch {}
  };

  const skillCount = kit.skillsInKit.length + kit.skills.length;
  const kbSeed = kit.knowledgeBase ? kit.seed : undefined;
  const runsOn = kitRunsOn(kit);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DialogHeader
        title={kit.name}
        titleAccessory={<KitCategoryTag category={kit.category} />}
        subtitle={kit.description}
        onClose={onClose}
      >
        {kit.publisher && (
          <div className="mt-1.5">
            <KitPublisher publisher={kit.publisher} />
          </div>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {connectionFamilyTags(kit.connections, templates.data ?? []).map(
            (family) => (
              <Badge key={family.id} variant="muted" size="sm">
                <span className="flex items-center gap-1.5">
                  {family.iconSlug && (
                    <ConnectionIcon
                      iconSlug={family.iconSlug}
                      alt=""
                      size={14}
                    />
                  )}
                  {family.title}
                </span>
              </Badge>
            ),
          )}
          {skillCount > 0 && (
            <Badge variant="muted" size="sm">
              {skillCount} {skillCount === 1 ? "skill" : "skills"}
            </Badge>
          )}
          {kit.video && (
            <a
              href={kit.video}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 text-sm text-foreground underline underline-offset-2"
            >
              Watch the walkthrough <Launch size={14} />
            </a>
          )}
        </div>
      </DialogHeader>

      <DialogBody>
        {kit.link && <LinkedKitNotice kit={kit} link={kit.link} />}
        {runsOn && (
          <p className="mb-6 text-sm text-muted-foreground">{runsOn}</p>
        )}
        {form.name && (
          <div
            className="mb-8 flex min-w-0 items-center gap-3"
            data-testid="kit-agent-identity"
          >
            <EditableIdentity
              name={form.name}
              avatar={avatar}
              onRename={(name) => update({ name })}
              onAvatarChange={(next) => update({ avatar: next })}
              avatarSize={36}
              nameClassName="text-base font-semibold text-foreground"
              nameTag="h2"
            />
          </div>
        )}
        {kbSeed && (
          <Section label="Knowledge base">
            <Row
              title={`${kit.name} knowledge base skills`}
              detail="Comes with the skills that file your notes and find them again."
              action={
                <Tooltip content={repositoryHint(kbSeed)}>
                  <a
                    href={kbSeed.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Open the ${kit.name} repository`}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <Launch size={16} />
                  </a>
                </Tooltip>
              }
            />
          </Section>
        )}

        {skillCount > 0 && (
          <Section label="Skills">
            {kit.skillsInKit.map((skill) => (
              <Row
                key={`in-kit:${skill.name}`}
                title={skill.name}
                detail={skill.description}
              />
            ))}
            {kit.skills.map((skill) => (
              <Row
                key={`external:${skill.source}:${skill.name}`}
                title={skill.name}
                detail={skill.source}
                tag={
                  <Badge variant="muted" size="sm">
                    installed at create
                  </Badge>
                }
              />
            ))}
          </Section>
        )}

        {kit.image && (
          <Section label="Framework">
            <Row
              title={kit.name}
              detail={kit.image.ref}
              tag={
                <Badge variant="muted" size="sm">
                  brings its own agent
                </Badge>
              }
            />
          </Section>
        )}

        {kit.seed && (
          <Section label="Repository">
            <Row
              title={kit.seed.url.replace("https://github.com/", "")}
              detail="The kit's instructions come from this repository."
              action={
                <Tooltip content={repositoryHint(kit.seed)}>
                  <a
                    href={kit.seed.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="Open the repository"
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <Launch size={16} />
                  </a>
                </Tooltip>
              }
            />
          </Section>
        )}

        <Section label="Network access">
          <Row
            title={EGRESS_PRESET_LABEL[kitEgressPreset(kit)]}
            detail={EGRESS_PRESET_DETAIL[kitEgressPreset(kit)]}
          />
          {kit.egressRules.map((rule) => (
            <Row
              key={formatEgressRuleInline(rule)}
              title={formatEgressRuleInline(rule)}
              tag={
                <Badge variant="muted" size="sm">
                  added by the kit
                </Badge>
              }
            />
          ))}
        </Section>

        {restrictedOffered && (
          <Section label="Security">
            <Row
              icon={<Locked size={16} className="text-foreground/80" />}
              title="Create as a restricted agent"
              detail={
                restrictedAllowed
                  ? `Keeps its data ${RESTRICTED_AGENT_INSIDE}. You'll see what changes before it's created.`
                  : "Not available for this kit: it needs full web access."
              }
              unavailable={!restrictedAllowed}
              action={
                <Checkbox
                  aria-label="Create as a restricted agent"
                  data-testid="starter-kit-restricted"
                  className="mt-0.5"
                  disabled={!restrictedAllowed}
                  checked={restricted}
                  onCheckedChange={(checked) =>
                    update({ restricted: checked === true })
                  }
                />
              }
            />
          </Section>
        )}

        {kit.startupItems.length > 0 && (
          <Section label="Login items">
            {kit.startupItems.map((item) => (
              <Row
                key={item.name}
                title={item.name}
                detail={item.description}
                code={startupItemCommandLine(item)}
                tag={
                  <Badge variant="muted" size="sm">
                    {item.enabled ? "starts at every boot" : "off at boot"}
                  </Badge>
                }
              />
            ))}
          </Section>
        )}

        {kit.link && kit.install && (
          <Section label="Install command">
            <Row
              title="Runs in the agent's workspace when it is created"
              code={kit.install.command}
            />
          </Section>
        )}

        {kit.link && kit.env.length > 0 && (
          <Section label="Environment">
            {kit.env.map((variable) => (
              <Row
                key={variable.name}
                title={variable.name}
                code={variable.value}
              />
            ))}
          </Section>
        )}

        {(connectionRequirements(kit).length > 0 ||
          kit.schedules.length > 0 ||
          offersChannels) && (
          <h2 className="mb-3 mt-8 text-base font-semibold text-foreground">
            You&apos;ll set up
          </h2>
        )}

        {connectionRequirements(kit).length > 0 && (
          <section className="mb-6">
            <SectionLabel spaced>Connections</SectionLabel>
            <KitRequirementsList
              kit={kit}
              granted={owned.filter((c) => grantedIds.has(c.id))}
              templateById={templateById}
              templates={templates.data ?? []}
              onRevoke={(id) => toggleConnection(id, false)}
              onConnect={setConnectAccepts}
            />
          </section>
        )}

        {kit.schedules.length > 0 && (
          <section className="mb-6">
            <SectionLabel spaced>Schedules</SectionLabel>
            <ul className="flex flex-col gap-3">
              {kit.schedules.map((schedule) => (
                <KitScheduleCard
                  key={schedule.name}
                  schedule={schedule}
                  override={form.scheduleOverrides.find(
                    (o) => o.name === schedule.name,
                  )}
                  skipped={form.skippedSchedules.includes(schedule.name)}
                  onChange={(patch) =>
                    update({
                      scheduleOverrides: withOverride(
                        form.scheduleOverrides,
                        schedule.name,
                        patch,
                      ),
                    })
                  }
                  onInvalid={(invalid) =>
                    setInvalidSchedules((prev) =>
                      invalid
                        ? [...new Set([...prev, schedule.name])]
                        : prev.filter((n) => n !== schedule.name),
                    )
                  }
                  onToggleSkipped={() =>
                    update({
                      skippedSchedules: toggleSkipped(
                        form.skippedSchedules,
                        schedule.name,
                      ),
                    })
                  }
                />
              ))}
            </ul>
            <p className="mt-3 text-sm text-muted-foreground">
              {kit.onboarding === false
                ? "Created with the kit author's defaults."
                : "Created with the kit author's defaults and held until onboarding finishes."}{" "}
              Adjust any of them, or skip what you do not want.
            </p>
          </section>
        )}

        <KitChannelsSection
          kit={kit}
          available={availableChannels}
          slackChannelIds={form.slackChannelIds}
          onSlackChannelIdsChange={(slackChannelIds) =>
            update({ slackChannelIds })
          }
        />
      </DialogBody>

      <DialogFooter className="justify-between">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft size={16} /> Back
        </Button>
        <Button
          onClick={() =>
            restricted ? setConfirmingRestricted(true) : void create()
          }
          disabled={!canCreate}
        >
          <Gift size={16} aria-hidden />
          {apply.isPending ? "Creating…" : "Use this starter kit"}
        </Button>
      </DialogFooter>
      <CreateRestrictedAgentDialog
        open={confirmingRestricted}
        onOpenChange={setConfirmingRestricted}
        onConfirm={() => void create()}
      />
      {connectAccepts && (
        <ConnectionCatalogModal
          accepts={connectAccepts}
          title={`Connect ${describeAccepts(connectAccepts, templateById)}`}
          subtitle="Pick one of your connections, or add a new one."
          onClose={() => setConnectAccepts(null)}
          sandbox={{
            grantedIds,
            onToggleGrant: toggleConnection,
            onRevoke: (ids) => {
              for (const id of ids) toggleConnection(id, false);
            },
            chooseScope,
          }}
          oauthReturnView={returnPath}
        />
      )}
      {signedInAccount && (
        <GrantGithubScopeDialog
          agent={{ id: "", name: chooseScope.agentName }}
          connection={signedInAccount}
          onGrantFull={() => {}}
          onChoose={(scope) => {
            toggleConnection(signedInAccount.id, true);
            chooseScope.onChoose(signedInAccount, scope);
          }}
          onClose={clearSignedIn}
        />
      )}
    </div>
  );
}
