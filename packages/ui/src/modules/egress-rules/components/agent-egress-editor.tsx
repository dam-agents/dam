import { Add } from "@carbon/icons-react";
import {
  type EgressPreset,
  type EgressRuleView,
  formatEgressRuleSource,
} from "api-server-api";
import { useMemo, useState } from "react";

import { FormField } from "@/components/form-field";
import {
  DialogActions,
  DialogBody,
  DialogHeader,
  Modal,
} from "@/components/modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardButton } from "@/components/ui/card-button";
import { DisclosureToggle } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { ListGroup } from "@/components/ui/list-group";
import { ListSection } from "@/components/ui/list-section";
import { RemoveButton } from "@/components/ui/remove-button";
import { Select } from "@/components/ui/select";

import { getUser } from "../../../auth.js";
import { useStore } from "../../../store.js";
import { useAgent } from "../../agents/api/queries.js";
import { SubAgentCopyNotice } from "../../agents/components/sub-agent-copy-notice.js";
import { SubAgentReachNotice } from "../../agents/components/sub-agent-parent-notice.js";
import {
  useIsSubAgent,
  useParentAgent,
  useSubAgents,
} from "../../agents/hooks/use-sub-agents.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { RESTRICTED_AGENT_INSIDE } from "../../agents/lib/restricted-agent-copy.js";
import { useAgentPageConnections } from "../../connections/api/queries.js";
import type { SectionHeaderSlot } from "../../sandboxes/components/sandbox-home-header.js";
import { useGuardedClose } from "../../sandboxes/hooks/use-guarded-close.js";
import {
  useApplyEgressPreset,
  useCreateEgressRule,
  useRestorePlatformRule,
  useRevokeEgressRule,
} from "../api/mutations.js";
import {
  useCurrentPreset,
  useEgressRulesForAgent,
  useInsideHosts,
  usePlatformRule,
} from "../api/queries.js";
import { denyRemovalQuestion, type SubAgentSide } from "../deny-removal.js";
import {
  confirmStagedGatewayRestart,
  describeGatewayRestart,
  stagedGatewayRestart,
  toPromotionRule,
} from "../gateway-restart.js";
import { formatHostPort, splitHostPort } from "../host-port.js";
import {
  egressHostError,
  groupRules,
  RULE_GROUP_TITLE,
  type RuleGroupKey,
} from "../rule-groups.js";

const EMPTY: EgressRuleView[] = [];
const ALL_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

interface RuleDraft {
  host: string;
  method: string;
  pathPattern: string;
  verdict: "allow" | "deny";
}

const EMPTY_DRAFT: RuleDraft = {
  host: "",
  method: "*",
  pathPattern: "*",
  verdict: "allow",
};

const EMPTY_HOSTS: readonly string[] = [];

function InsideHostsNote({ hosts }: { hosts: readonly string[] }) {
  return (
    <div
      className="mb-4 rounded-md border border-border bg-muted/40 px-4 py-3 text-sm"
      data-testid="egress-inside-hosts"
    >
      <p className="text-foreground">
        This agent is restricted. It reaches hosts {RESTRICTED_AGENT_INSIDE} and
        the hosts of its connections. A request to any other host waits for your
        approval, one request at a time. You can deny a host, but nobody can
        allow one.
      </p>
      {hosts.length === 0 ? (
        <p className="mt-2 text-muted-foreground">
          This install lists no hosts {RESTRICTED_AGENT_INSIDE}.
        </p>
      ) : (
        <>
          <p className="mt-3 text-xs font-medium text-foreground">
            Hosts {RESTRICTED_AGENT_INSIDE}, always trusted
          </p>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-muted-foreground">
            {hosts.map((host) => (
              <li key={host}>{host}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function AgentEgressEditor({
  agentId,
  header,
}: {
  agentId: string;
  header: SectionHeaderSlot;
}) {
  const {
    data: rules = EMPTY,
    isLoading,
    isError,
  } = useEgressRulesForAgent(agentId);
  const { data: currentPreset = null } = useCurrentPreset(agentId);
  const { data: platformRule } = usePlatformRule(agentId);
  const revokeRule = useRevokeEgressRule();
  const showConfirm = useStore((s) => s.showConfirm);
  const [adding, setAdding] = useState(false);
  const [choosingPreset, setChoosingPreset] = useState(false);
  const [query, setQuery] = useState("");
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const groups = useMemo(() => groupRules(rules, query), [rules, query]);
  const { data: connections } = useAgentPageConnections(agentId);
  const connectionNames = useMemo(
    () => new Map((connections ?? []).map((c) => [c.id, c.name])),
    [connections],
  );
  const me = getUser()?.profile.sub;
  const isSubAgent = useIsSubAgent(agentId);
  const parent = useParentAgent(agentId);
  const subAgents = useSubAgents(agentId);
  const side: SubAgentSide =
    isSubAgent || parent ? "sub-agent" : subAgents.length > 0 ? "parent" : null;
  const agent = useAgent(agentId);
  const restricted = agent?.restricted === true;
  const opens =
    agent !== null && holds(agent.access, "egressAllowances:manage");
  const { data: insideHosts = EMPTY_HOSTS } = useInsideHosts(restricted);

  const revoke = async (rule: EgressRuleView) => {
    if (
      await confirmStagedGatewayRestart(
        showConfirm,
        agentId,
        { removeIds: [rule.id] },
        "Revoke and restart",
        rule.verdict === "deny"
          ? denyRemovalQuestion(formatHostPort(rule), side)
          : undefined,
      )
    )
      revokeRule.mutate({ id: rule.id });
  };

  return (
    <>
      {header()}
      <SubAgentCopyNotice
        agentId={agentId}
        section="network"
        className="mb-4"
      />
      <SubAgentReachNotice
        agentId={agentId}
        section="network"
        className="mb-4"
      />
      <div className="mb-3 flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setAdding(true)}
          data-testid="egress-rule-new"
        >
          <Add size={16} />
          Create rule
        </Button>
        {opens && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setChoosingPreset(true)}
            data-testid="egress-preset-open"
          >
            Apply preset
          </Button>
        )}
      </div>
      {restricted && <InsideHostsNote hosts={insideHosts} />}
      <ListSection
        loading={isLoading}
        error={isError && "Couldn't load the rules."}
        isEmpty={rules.length === 0 && platformRule?.state !== "removed"}
        empty={
          restricted
            ? "No rules. You can deny a host for this agent, and nothing else."
            : "No rules yet. Every outbound request will need your approval."
        }
      >
        {(rules.length > 10 || query !== "") && (
          <div className="px-4 py-2.5">
            <Input
              type="search"
              size="sm"
              aria-label="Search rules"
              placeholder="Search hosts and paths"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
        {groups.length === 0 && (rules.length > 0 || query !== "") && (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            No rule matches “{query.trim()}”.
          </p>
        )}
        {!query.trim() && <RemovedPlatformRule agentId={agentId} />}
        {groups.map((g) => {
          // UNIT_BOUNDARY_DESCRIPTION: only the groups whose rules come from somewhere else fold — a connection's rules repeat what the Connections section already lists, a preset's are a hundred lines of someone else's defaults, and the platform's one rule is the platform's, not the reader's — while the reader's own rules and a kit's stay open; a search shows every match.
          const collapsible =
            !query.trim() &&
            (g.key === "connection" ||
              g.key === "preset" ||
              g.key === "platform");
          const open = !collapsible || (openGroups[g.key] ?? false);
          return (
            <ListGroup
              key={g.key}
              title={
                g.key === "preset"
                  ? `Preset: ${presetTitle(g.rules)} (${g.rules.length})`
                  : `${RULE_GROUP_TITLE[g.key]} (${g.rules.length})`
              }
              testId={`egress-group-${g.key}`}
              accessory={
                <div className="ml-auto flex items-center gap-2">
                  {g.key === "preset" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid="egress-preset-change"
                      onClick={() => setChoosingPreset(true)}
                    >
                      Change
                    </Button>
                  )}
                  {collapsible && (
                    <DisclosureToggle
                      open={open}
                      onToggle={() =>
                        setOpenGroups((prev) => ({ ...prev, [g.key]: !open }))
                      }
                      className="text-sm text-muted-foreground hover:text-foreground"
                    >
                      {open ? "Hide" : "Show"}
                    </DisclosureToggle>
                  )}
                </div>
              }
            >
              {open && (
                <>
                  {g.key === "platform" && (
                    <p
                      className="px-4 pt-1 text-xs text-muted-foreground"
                      data-testid="egress-platform-note"
                    >
                      Lets this agent open the Apps shared with it, from its
                      sandbox. Its gateway sends its key with these requests,
                      and each App decides whether to let it in. Remove it to
                      turn that off; you can restore it here.
                    </p>
                  )}
                  {g.rules.map((r) => (
                    <RuleRow
                      key={r.id}
                      rule={r}
                      group={g.key}
                      decidedByYou={r.decidedBy === me}
                      connectionName={
                        r.source.startsWith("connection:")
                          ? connectionNames.get(
                              r.source.slice("connection:".length),
                            )
                          : undefined
                      }
                      disabled={revokeRule.isPending}
                      onRevoke={() => void revoke(r)}
                    />
                  ))}
                </>
              )}
            </ListGroup>
          );
        })}
      </ListSection>

      {choosingPreset && (
        <PresetModal
          agentId={agentId}
          current={currentPreset}
          onClose={() => setChoosingPreset(false)}
        />
      )}

      {adding && (
        <NewRuleModal
          agentId={agentId}
          rules={rules}
          denyOnly={!opens}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}

function presetTitle(rules: readonly EgressRuleView[]): string {
  const raw = rules[0]?.source.startsWith("preset:")
    ? rules[0].source.slice("preset:".length)
    : "";
  return PRESETS.find((p) => p.value === raw)?.title ?? raw;
}

const PRESETS: { value: EgressPreset; title: string; description: string }[] = [
  {
    value: "trusted",
    title: "Trusted defaults",
    description:
      "Allows common registries and APIs: npm, PyPI, GitHub, Anthropic, …",
  },
  {
    value: "none",
    title: "Strict default-deny",
    description:
      "Adds no rules: every request needs your approval or a rule of your own.",
  },
  {
    value: "all",
    title: "Allow everything",
    description: "The agent can reach any host. For development only.",
  },
];

function PresetModal({
  agentId,
  current,
  onClose,
}: {
  agentId: string;
  current: EgressPreset | null;
  onClose: () => void;
}) {
  const applyPreset = useApplyEgressPreset();
  const showConfirm = useStore((s) => s.showConfirm);
  const [picked, setPicked] = useState<EgressPreset>(current ?? "trusted");
  const apply = async () => {
    if (
      picked === "all" &&
      !(await showConfirm(
        "The agent can reach any host. You can still narrow it with deny rules.",
        "Allow everything?",
        { kind: "destructive", confirmLabel: "Allow everything" },
      ))
    )
      return;
    applyPreset.mutate({ agentId, preset: picked }, { onSuccess: onClose });
  };
  return (
    <Modal onClose={applyPreset.isPending ? undefined : onClose}>
      <DialogHeader
        onClose={onClose}
        closeDisabled={applyPreset.isPending}
        title="Use a preset"
        subtitle="A preset replaces the rules the previous preset added. Your own rules and rules from connections stay."
      />
      <DialogBody className="flex flex-col gap-3">
        <div
          role="radiogroup"
          aria-label="Preset"
          className="flex flex-col gap-3"
        >
          {PRESETS.map((p) => (
            <CardButton
              key={p.value}
              role="radio"
              aria-checked={picked === p.value}
              selected={picked === p.value}
              onClick={() => setPicked(p.value)}
              className="flex flex-col items-start gap-1 p-4"
              data-testid={`egress-preset-${p.value}`}
            >
              <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                {p.title}
                {current === p.value && <Badge variant="muted">Current</Badge>}
              </span>
              <span className="text-sm text-muted-foreground">
                {p.description}
              </span>
            </CardButton>
          ))}
        </div>
      </DialogBody>
      <DialogActions
        onCancel={onClose}
        cancelDisabled={applyPreset.isPending}
        label="Apply preset"
        pendingLabel="Applying…"
        pending={applyPreset.isPending}
        disabled={picked === current}
        onSubmit={() => void apply()}
        testId="egress-preset-apply"
      />
    </Modal>
  );
}

function NewRuleModal({
  agentId,
  rules,
  onClose,
  denyOnly,
}: {
  agentId: string;
  rules: EgressRuleView[];
  onClose: () => void;
  denyOnly: boolean;
}) {
  const createRule = useCreateEgressRule();
  const showConfirm = useStore((s) => s.showConfirm);
  const initialVerdict = denyOnly ? "deny" : EMPTY_DRAFT.verdict;
  const [draft, setDraft] = useState<RuleDraft>({
    ...EMPTY_DRAFT,
    verdict: initialVerdict,
  });
  const hostError = egressHostError(draft.host);
  const complete =
    draft.host.trim().length > 0 &&
    !hostError &&
    draft.pathPattern.trim().length > 0;
  const close = useGuardedClose(
    draft.host.trim() !== "" ||
      draft.method !== EMPTY_DRAFT.method ||
      draft.pathPattern !== EMPTY_DRAFT.pathPattern ||
      draft.verdict !== initialVerdict,
    onClose,
  );
  const restart = stagedGatewayRestart({
    current: rules,
    adds: complete ? [toPromotionRule(draft)] : [],
  });

  const add = async () => {
    if (!complete || createRule.isPending) return;
    const next = {
      host: draft.host.trim(),
      method: draft.method,
      pathPattern: draft.pathPattern.trim(),
      verdict: draft.verdict,
    };
    if (
      !(await confirmStagedGatewayRestart(
        showConfirm,
        agentId,
        { adds: [toPromotionRule(next)] },
        "Add and restart",
      ))
    )
      return;
    createRule.mutate(
      { agentId, ...next, ...splitHostPort(next.host) },
      { onSuccess: onClose },
    );
  };

  return (
    <Modal onClose={createRule.isPending ? undefined : () => void close()}>
      <form
        className="contents"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <DialogHeader
          onClose={() => void close()}
          closeDisabled={createRule.isPending}
          title="New rule"
        />
        <DialogBody className="flex flex-col gap-4">
          <FormField label="Host" error={hostError}>
            <Input
              autoFocus
              aria-invalid={hostError ? true : undefined}
              variant={hostError ? "invalid" : undefined}
              value={draft.host}
              onChange={(e) => setDraft({ ...draft, host: e.target.value })}
              placeholder="api.anthropic.com"
            />
          </FormField>
          <div className="grid grid-cols-2 gap-4">
            <FormField label="Method">
              <Select
                value={draft.method}
                onChange={(e) => setDraft({ ...draft, method: e.target.value })}
              >
                <option value="*">Any method</option>
                {ALL_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="Verdict">
              <Select
                value={draft.verdict}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    verdict: e.target.value as "allow" | "deny",
                  })
                }
              >
                {!denyOnly && <option value="allow">Allow</option>}
                <option value="deny">Deny</option>
              </Select>
            </FormField>
          </div>
          <FormField label="Path">
            <Input
              value={draft.pathPattern}
              onChange={(e) =>
                setDraft({ ...draft, pathPattern: e.target.value })
              }
              placeholder="*  or  /v1/messages*"
              variant="monospace"
            />
          </FormField>
          {restart.willRestart && (
            <p className="text-sm text-warning">
              {describeGatewayRestart(restart)}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Use <code>*</code> as a wildcard.
          </p>
        </DialogBody>
        <DialogActions
          onCancel={() => void close()}
          cancelDisabled={createRule.isPending}
          label="Create rule"
          pendingLabel="Creating…"
          pending={createRule.isPending}
          disabled={!complete}
          testId="egress-rule-add"
        />
      </form>
    </Modal>
  );
}

function RuleRow({
  rule,
  group,
  decidedByYou,
  connectionName,
  disabled,
  onRevoke,
}: {
  rule: EgressRuleView;
  group: RuleGroupKey;
  decidedByYou: boolean;
  connectionName: string | undefined;
  disabled: boolean;
  onRevoke: () => void;
}) {
  const host = formatHostPort(rule);
  const sourceLabel =
    group === "connection"
      ? connectionName && `from ${connectionName}`
      : rule.source === "inbox"
        ? formatEgressRuleSource(rule.source)
        : group === "platform"
          ? "for Apps"
          : null;
  return (
    <div className="@container flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
      <Badge
        size="sm"
        variant={rule.verdict === "allow" ? "success" : "danger"}
        className="shrink-0"
      >
        {rule.verdict === "allow" ? "Allow" : "Deny"}
      </Badge>
      <span className="w-[60px] shrink-0 font-mono text-xs text-muted-foreground">
        {rule.method === "*" ? "Any" : rule.method}
      </span>
      <span className="min-w-[8rem] flex-1 truncate font-medium" title={host}>
        {host}
        {rule.pathPattern !== "*" && (
          <span className="font-mono text-xs font-normal text-muted-foreground">
            {" "}
            {rule.pathPattern}
          </span>
        )}
      </span>
      {sourceLabel && (
        <Badge
          size="sm"
          variant="muted"
          className="hidden shrink-0 whitespace-nowrap @md:inline-flex"
        >
          {sourceLabel}
        </Badge>
      )}
      {group === "own" && (decidedByYou || rule.decidedByEmail) && (
        <span className="hidden shrink-0 text-xs text-muted-foreground @lg:block">
          by {decidedByYou ? "you" : rule.decidedByEmail}
        </span>
      )}
      <RemoveButton
        label={`Revoke rule for ${host}`}
        tooltip="Revoke rule"
        onClick={onRevoke}
        disabled={disabled}
      />
    </div>
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the platform's Environments rule after its owner removed it: one line in its own group, with a Restore, so the owner can turn the access back on where they turned it off. The platform never restores it by itself.
function RemovedPlatformRule({ agentId }: { agentId: string }) {
  const { data: platform } = usePlatformRule(agentId);
  const restore = useRestorePlatformRule();
  if (platform?.state !== "removed") return null;
  return (
    <ListGroup
      title={RULE_GROUP_TITLE.platform}
      testId="egress-group-platform-removed"
      accessory={
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          disabled={restore.isPending}
          onClick={() => restore.mutate({ agentId })}
          data-testid="egress-platform-restore"
        >
          Restore
        </Button>
      }
    >
      <p className="px-4 py-2.5 text-sm text-muted-foreground">
        Removed: this agent cannot open Apps shared with it ({platform.host}).
      </p>
    </ListGroup>
  );
}
