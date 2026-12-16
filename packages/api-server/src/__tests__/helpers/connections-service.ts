import type { GitHubAppEngine } from "../../modules/connections/infrastructure/github-app-engine.js";
import type { Connection, GrantScope, GrantToolAccess } from "api-server-api";

import type { ConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import { createConnectionsService } from "../../modules/connections/services/connections-service.js";
import {
  createContributionFanOut,
  type FanOutPort,
} from "../../modules/connections/services/contribution-fanout.js";
import type { RuntimeMutator } from "../../modules/runtime-delivery/index.js";
import type {
  ConnectionsRepository,
  GrantToolAnswerRow,
} from "../../modules/connections/infrastructure/connections-repository.js";
import {
  accessOfRows,
  answerRuleOf,
  descriptionRewriteOf,
  type DescribedRule,
  personSaveOf,
  rowsOfAccess,
  scopeOfAnswerRule,
  storesAccess,
  type ToolRuleOrigin,
  type ToolRuleRow,
} from "../../modules/connections/infrastructure/tool-rule-rows.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import type { XactLock } from "../../core/xact-lock.js";
import type { ProviderModelCatalog } from "../../modules/connections/services/provider-model-catalog.js";
import type { DamKeyPort } from "../../modules/connections/domain/dam-connection.js";
import type { GrantCheck } from "../../modules/connections/domain/grant-escalation.js";
import type {
  McpToolLister,
  McpToolListOutcome,
} from "../../modules/connections/domain/tool-access.js";
import type {
  SlackChannelLister,
  SlackChannelListOutcome,
} from "../../modules/connections/domain/slack-channels.js";

/**
 * TEST_OVERVIEW: the in-memory Connections store and service wiring the
 * deployment-owned provider tests read, so the deployment CurveBender's
 * regressions run against one fake.
 */
export function unused<T extends object>(fields: Partial<T> = {}): T {
  return new Proxy(fields, {
    get(target, key) {
      if (key in target) return Reflect.get(target, key);
      throw new Error(`Unexpected dependency: ${String(key)}`);
    },
  }) as T;
}

export function keyedMutex(): XactLock {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(fn);
    tails.set(
      key,
      run.catch(() => {}),
    );
    return run;
  };
}

/** UNIT_BOUNDARY_DESCRIPTION: the launching parent of every Agent in a suite with no child Agents: none, so each new grant takes the starting access. */
export const noConnectionsParent = async (): Promise<string | null> => null;

// TEST_OVERVIEW: the grant check of a suite whose owner acts in person: no Agent has a stored parent, and every host is reached.
export const ownerGrantCheck = (ownerId = "owner"): GrantCheck => ({
  principal: { kind: "user", id: ownerId },
  parentOf: async () => null,
  reaches: async () => () => true,
});

export interface FakeMcpToolLister extends McpToolLister {
  calls: { url: string; headers: Record<string, string> }[];
  answer: McpToolListOutcome;
}

export function fakeMcpToolLister(
  answer: McpToolListOutcome = { ok: true, tools: [] },
): FakeMcpToolLister {
  const lister: FakeMcpToolLister = {
    calls: [],
    answer,
    list: async (url, headers) => {
      lister.calls.push({ url: url.toString(), headers });
      return lister.answer;
    },
  };
  return lister;
}

export function fakeSlackChannelLister(
  answer: SlackChannelListOutcome = { ok: true, channels: [] },
): SlackChannelLister {
  return { list: async () => answer };
}

export interface StoredSecret {
  fields: Record<string, string>;
  annotations: Record<string, string>;
  labels?: Record<string, string>;
  purpose: string;
}

export interface ConnectionsStore {
  rows: Map<string, Connection>;
  grants: Set<string>;
  grantAccess: Map<string, GrantToolAccess | null>;
  grantChannels: Map<string, readonly string[] | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the remembered answers of each grant's Ask once rules, by `<connection>|<agent>`; an answer whose rule is written again goes, as the table's rows do. */
  grantAnswers: Map<string, GrantToolAnswerRow[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: where each stored rule of a grant came from, by `<connection>|<agent>` and the rule's scope; a rule none names was set by a person. */
  grantOrigins: Map<string, Map<string, StoredOrigin>>;
  grantScopes: Map<string, { scope: GrantScope | null; derivedKey: string }>;
  secrets: Map<string, StoredSecret>;
}

interface StoredOrigin {
  readonly origin: ToolRuleOrigin;
  readonly reason: string | null;
  readonly described?: DescribedRule | null;
  readonly chosen?: boolean | null;
  readonly updatedBy: string;
  readonly updatedAt: Date;
}

const scopeKeyOf = (
  row: Pick<ToolRuleRow, "toolGroup" | "tool" | "operation">,
) => JSON.stringify([row.toolGroup, row.tool, row.operation]);

export const newConnectionsStore = (): ConnectionsStore => ({
  rows: new Map(),
  grants: new Set(),
  grantAccess: new Map(),
  grantChannels: new Map(),
  grantAnswers: new Map(),
  grantOrigins: new Map(),
  grantScopes: new Map(),
  secrets: new Map(),
});

export interface SecretReads {
  get: number;
  getField: number;
}

export function memorySecretStore(
  secrets: Map<string, StoredSecret>,
  reads: SecretReads = { get: 0, getField: 0 },
): SecretStore {
  let minted = 0;
  return unused<SecretStore>({
    storeId: "test",
    mintRef: (meta) => ({
      storeId: "test",
      path: `${meta.purpose}-${++minted}`,
      field: "",
    }),
    put: async (ref, fields, meta) =>
      void secrets.set(ref.path, {
        fields,
        annotations: meta.extraAnnotations ?? {},
        labels: meta.extraLabels ?? {},
        purpose: meta.purpose,
      }),
    get: async (ref) => {
      reads.get++;
      return secrets.get(ref.path)?.fields ?? null;
    },
    putFields: async (ref, fields) =>
      void secrets.set(ref.path, {
        fields: { ...(secrets.get(ref.path)?.fields ?? {}), ...fields },
        annotations: secrets.get(ref.path)?.annotations ?? {},
        purpose: secrets.get(ref.path)?.purpose ?? "connection",
      }),
    getField: async (ref) => {
      reads.getField++;
      return secrets.get(ref.path)?.fields[ref.field] ?? null;
    },
    delete: async (ref) => void secrets.delete(ref.path),
  });
}

export function serviceHarness(opts: {
  templates: ConnectionTemplateRegistry;
  ownerId?: string;
  signedIn?: boolean;
  isOwnedAgent?: (agentId: string) => Promise<boolean>;
  agentHasEditors?: (agentId: string) => Promise<boolean>;
  parentOf?: (agentId: string) => Promise<string | null>;
  sentryOn?: (agentId: string) => Promise<boolean>;
  grantCheck?: GrantCheck;
  store?: ConnectionsStore;
  lock?: XactLock;
  brandName: string;
  curveBenderDeploymentKey?: string | null;
  damKey?: DamKeyPort;
  mcpToolLister?: McpToolLister;
  slackChannelLister?: SlackChannelLister;
  insert?: (row: Connection) => Promise<void>;
  grantSetFails?: (connectionId: string) => boolean;
  setGrantChannelsFails?: (connectionId: string, agentId: string) => boolean;
  fanOutApply?: (
    agentId: string,
    ownedSourceIds: ReadonlySet<string>,
  ) => Promise<void>;
  fanOutProject?: (agentId: string, connectionIds: string[]) => Promise<void>;
  fanOutSync?: (
    input: Parameters<FanOutPort["syncEgressHosts"]>[0],
  ) => Promise<void>;
  fanOutPublish?: (agentId: string) => Promise<void>;
  fanOutEvent?: (
    agentId: string,
    event: { kind: string; payload: unknown },
  ) => Promise<void>;
  adoptDamKey?: (input: {
    id: string;
    keyId: string;
    previousKeyId: string | null;
  }) => Promise<void>;
  providerModelCatalog?: ProviderModelCatalog;
  githubAppEngine?: Partial<GitHubAppEngine>;
}) {
  const store = opts.store ?? newConnectionsStore();
  const {
    rows,
    grants,
    grantAccess,
    grantAnswers,
    grantChannels,
    grantOrigins,
    grantScopes,
    secrets,
  } = store;
  const storedRowsOf = (key: string) => {
    const access = grantAccess.get(key);
    const origins = grantOrigins.get(key) ?? new Map<string, StoredOrigin>();
    return (access ? rowsOfAccess(access) : []).map((row) => {
      const origin = origins.get(scopeKeyOf(row));
      return {
        ...row,
        id: scopeKeyOf(row),
        origin: origin?.origin ?? ("user" as const),
        reason: origin?.reason ?? null,
        describedMode: origin?.described?.mode ?? null,
        describedReason: origin?.described?.reason ?? null,
        chosen: origin?.chosen ?? null,
        updatedBy: origin?.updatedBy ?? "owner",
        updatedAt: origin?.updatedAt ?? new Date(0),
      };
    });
  };
  const dropAnswersOf = (key: string, gone: ReadonlySet<string>) =>
    grantAnswers.set(
      key,
      (grantAnswers.get(key) ?? []).filter(
        (answer) =>
          !answer.rule || !gone.has(scopeKeyOf(scopeOfAnswerRule(answer.rule))),
      ),
    );
  const secretReads: SecretReads = { get: 0, getField: 0 };
  const fannedOut: string[] = [];
  const grantKey = (connectionId: string, agentId: string) =>
    `${connectionId}|${agentId}`;
  const grantOne = (
    connectionId: string,
    agentId: string,
    toolAccess: GrantToolAccess | null,
    channels: readonly string[] | null,
    own?: { scope: GrantScope | null; derivedKey: string },
  ) => {
    if (grants.has(grantKey(connectionId, agentId))) return;
    grants.add(grantKey(connectionId, agentId));
    grantAccess.set(grantKey(connectionId, agentId), toolAccess);
    grantOrigins.set(
      grantKey(connectionId, agentId),
      new Map(
        (toolAccess ? rowsOfAccess(toolAccess) : []).map((row) => [
          scopeKeyOf(row),
          {
            origin: "user" as const,
            reason: null,
            chosen: false,
            updatedBy: "owner",
            updatedAt: new Date(0),
          },
        ]),
      ),
    );
    grantChannels.set(grantKey(connectionId, agentId), channels);
    if (own) grantScopes.set(grantKey(connectionId, agentId), own);
  };
  const agentsOf = (connectionId: string) =>
    [...grants]
      .map((g) => g.split("|"))
      .filter(([c]) => c === connectionId)
      .map(([, a]) => a!);
  const svc = createConnectionsService({
    agentHasEditors: opts.agentHasEditors ?? (async () => false),
    signedIn: opts.signedIn ?? true,
    parentOf: opts.parentOf ?? noConnectionsParent,
    ...(opts.sentryOn && { sentryOn: opts.sentryOn }),
    grantCheck: opts.grantCheck ?? ownerGrantCheck(opts.ownerId ?? "owner"),
    harnesses: { default: "claude-code", harnesses: [] },
    isOwnedAgent: opts.isOwnedAgent ?? (async () => true),
    ownerId: opts.ownerId ?? "owner",
    templates: opts.templates,
    repo: unused<ConnectionsRepository>({
      insert:
        opts.insert ??
        (async (c) => {
          if ([...rows.values()].some((r) => r.name === c.name))
            throw Object.assign(new Error("duplicate"), { code: "23505" });
          rows.set(c.id, c);
        }),
      get: async (id, ownerId) => {
        const row = rows.get(id);
        return row?.ownerId === ownerId ? row : null;
      },
      getById: async (id) => rows.get(id) ?? null,
      listByOwner: async () => [...rows.values()],
      listChildren: async (parentId) =>
        [...rows.values()].filter((c) => c.parentId === parentId),
      listByOwnerOldestFirst: async () => [...rows.values()],
      mergeInputs: async (id, patch) =>
        void rows.set(id, {
          ...rows.get(id)!,
          inputs: { ...rows.get(id)!.inputs, ...patch },
        }),
      adoptDamKey:
        opts.adoptDamKey ??
        (async ({ id, keyId }) => {
          const row = rows.get(id);
          if (!row) return;
          rows.set(id, { ...row, inputs: { ...row.inputs, apiKeyId: keyId } });
        }),
      updateContributions: async (id, contributions) =>
        void rows.set(id, { ...rows.get(id)!, contributions }),
      updateAuth: async (id, auth) =>
        void rows.set(id, { ...rows.get(id)!, auth }),
      updateToolList: async (id, list) => {
        const row = rows.get(id)!;
        rows.set(id, { ...row, toolAccess: { ...row.toolAccess, ...list } });
      },
      setToolMode: async (id, mode) => {
        const row = rows.get(id)!;
        rows.set(id, {
          ...row,
          toolAccess: {
            tools: null,
            listedAt: null,
            listError: null,
            ...row.toolAccess,
            mode,
          },
        });
        for (const key of grantAccess.keys())
          if (key.startsWith(`${id}|`)) {
            grantAccess.set(key, null);
            grantAnswers.delete(key);
            grantOrigins.delete(key);
          }
      },
      updateName: async (id, name) =>
        void rows.set(id, { ...rows.get(id)!, name }),
      delete: async (id) => {
        rows.delete(id);
        for (const g of grants) if (g.startsWith(`${id}|`)) grants.delete(g);
      },
      grant: async (c, a, toolAccess, own) => {
        if (opts.grantSetFails?.(c)) throw new Error("grant failed");
        grantOne(c, a, toolAccess, null, own);
      },
      grantSet: async (agentId, { grants: wanted, rescopes }) => {
        if (wanted.some((row) => opts.grantSetFails?.(row.connectionId)))
          throw new Error("grant failed");
        for (const row of wanted)
          grantOne(
            row.connectionId,
            agentId,
            row.toolAccess,
            row.channels,
            row.own,
          );
        for (const rescope of rescopes)
          if (grants.has(grantKey(rescope.connectionId, agentId)))
            grantScopes.set(grantKey(rescope.connectionId, agentId), {
              scope: rescope.scope,
              derivedKey: rescope.derivedKey,
            });
      },
      revoke: async (c, a) => {
        grants.delete(grantKey(c, a));
        grantAccess.delete(grantKey(c, a));
        grantChannels.delete(grantKey(c, a));
        grantAnswers.delete(grantKey(c, a));
        grantOrigins.delete(grantKey(c, a));
        grantScopes.delete(grantKey(c, a));
      },
      setGrantToolAccess: async (
        c,
        a,
        toolAccess,
        actor,
        readTools = [],
        choices = {},
        startedFrom,
      ) => {
        const key = grantKey(c, a);
        if (!grants.has(key)) return "not-granted";
        const stored = storedRowsOf(key);
        if (startedFrom && !storesAccess(stored, startedFrom)) return "changed";
        const { deleted, inserted, claimed } = personSaveOf(
          stored,
          toolAccess,
          readTools,
          choices,
        );
        const gone = new Set(deleted.map((row) => row.id));
        dropAnswersOf(key, gone);
        const kept = stored.filter((row) => !gone.has(row.id));
        const origins = new Map(grantOrigins.get(key) ?? []);
        for (const id of gone) origins.delete(id);
        for (const row of [...inserted, ...claimed.map((c) => c.saved)])
          origins.set(scopeKeyOf(row), {
            origin: row.origin,
            reason: row.reason,
            described: row.described,
            chosen: row.chosen,
            updatedBy: actor,
            updatedAt: new Date(),
          });
        grantOrigins.set(key, origins);
        const named = (row: Parameters<typeof scopeKeyOf>[0]) =>
          rowsOfAccess(toolAccess).some(
            (w) => scopeKeyOf(w) === scopeKeyOf(row),
          );
        const stayed =
          kept.some((row) => !named(row)) ||
          inserted.some((row) => !named(row));
        grantAccess.set(
          key,
          stayed ? accessOfRows([...kept, ...inserted]) : toolAccess,
        );
        return "saved";
      },
      setGrantChannels: async (c, a, channels) => {
        if (opts.setGrantChannelsFails?.(c, a)) return false;
        if (!rows.has(c) || !grants.has(grantKey(c, a))) return false;
        grantChannels.set(grantKey(c, a), channels);
        return true;
      },
      writeDescriptionToolRules: async (c, a, rules, opts) => {
        const key = grantKey(c, a);
        if (!grants.has(key)) return null;
        const stored = storedRowsOf(key);
        const filled = stored.length === 0;
        const origins = new Map(grantOrigins.get(key) ?? []);
        const rewrite = descriptionRewriteOf(stored, rules, opts);
        const gone = new Set(rewrite.deleted.map((row) => row.id));
        dropAnswersOf(key, gone);
        for (const id of gone) origins.delete(id);
        const now = new Date();
        for (const { row, described } of rewrite.noted)
          origins.set(row.id, {
            origin: row.origin,
            reason: row.reason,
            described,
            chosen: row.chosen,
            updatedBy: row.updatedBy,
            updatedAt: row.updatedAt,
          });
        for (const { row, reason } of rewrite.reworded)
          origins.set(row.id, {
            origin: "description",
            reason,
            chosen: row.chosen,
            updatedBy: opts.actor,
            updatedAt: now,
          });
        for (const row of rewrite.inserted)
          origins.set(scopeKeyOf(row), {
            origin: "description",
            reason: row.reason,
            chosen: false,
            updatedBy: opts.actor,
            updatedAt: now,
          });
        grantOrigins.set(key, origins);
        grantAccess.set(
          key,
          accessOfRows([
            ...stored.filter((row) => !gone.has(row.id)),
            ...rewrite.inserted,
          ]),
        );
        return {
          written: rewrite.inserted.length,
          reworded: rewrite.reworded.length,
          unchanged: rewrite.unchanged,
          removed: rewrite.deleted.length,
          skipped: rewrite.skipped,
          filled,
        };
      },
      listToolRuleOrigins: async (agentId) =>
        [...rows.keys()]
          .filter((c) => grants.has(grantKey(c, agentId)))
          .flatMap((connectionId) =>
            storedRowsOf(grantKey(connectionId, agentId)).map((row) => ({
              connectionId,
              rule: answerRuleOf(row),
              mode: row.mode,
              origin: row.origin,
              reason: row.reason,
              described: row.describedMode
                ? { mode: row.describedMode, reason: row.describedReason ?? "" }
                : null,
              chosen: row.chosen,
              updatedBy: row.updatedBy,
              updatedAt: row.updatedAt,
            })),
          ),
      listToolAnswers: async (agentId) =>
        [...grantAnswers.values()]
          .flat()
          .filter((answer) => answer.agentId === agentId),
      resetToolAnswer: async (c, a, rule) => {
        const key = grantKey(c, a);
        const answers = grantAnswers.get(key) ?? [];
        const found = answers.find(
          (answer) =>
            answer.rule &&
            JSON.stringify(scopeOfAnswerRule(answer.rule)) ===
              JSON.stringify(scopeOfAnswerRule(rule)),
        );
        if (!found) return null;
        grantAnswers.set(
          key,
          answers.filter((answer) => answer !== found),
        );
        return found;
      },
      setGrantScope: async (c, a, scope, derivedKey) => {
        if (!grants.has(grantKey(c, a))) return false;
        if (derivedKey === null) grantScopes.delete(grantKey(c, a));
        else grantScopes.set(grantKey(c, a), { scope, derivedKey });
        return true;
      },
      listGrantedConnections: async (agentId) =>
        [...rows.values()]
          .filter((c) => grants.has(grantKey(c.id, agentId)))
          .map((connection) => ({
            connection,
            toolAccess:
              grantAccess.get(grantKey(connection.id, agentId)) ?? null,
            channels:
              grantChannels.get(grantKey(connection.id, agentId)) ?? null,
          })),
      listAgentGrants: async (agentId) =>
        [...rows.keys()]
          .filter((c) => grants.has(grantKey(c, agentId)))
          .map((connectionId) => ({
            connectionId,
            grantedAt: new Date(0),
            preferred: false,
            toolAccess:
              grantAccess.get(grantKey(connectionId, agentId)) ?? null,
            channels:
              grantChannels.get(grantKey(connectionId, agentId)) ?? null,
            scope:
              grantScopes.get(grantKey(connectionId, agentId))?.scope ?? null,
            derivedKey:
              grantScopes.get(grantKey(connectionId, agentId))?.derivedKey ??
              null,
          })),
      listGrantKeys: async (c) => [
        ...new Set(
          [...grantScopes]
            .filter(([k]) => k.startsWith(`${c}|`))
            .map(([, v]) => v.derivedKey),
        ),
      ],
      listAgentsForConnection: async (id) =>
        rows.has(id) ? ["agent-1", ...agentsOf(id)] : [],
      listConnectionsForAgent: async (agentId) =>
        [...rows.values()].filter((c) => grants.has(grantKey(c.id, agentId))),
    }),
    secretStore: memorySecretStore(secrets, secretReads),
    fanOut: createContributionFanOut({
      port: unused<FanOutPort>({
        setConnectionGrants: async (agentId, connectionIds) => {
          fannedOut.push(agentId);
          if (opts.fanOutProject)
            await opts.fanOutProject(agentId, connectionIds);
        },
        syncEgressHosts: async (input) => {
          if (opts.fanOutApply)
            await opts.fanOutApply(input.agentId, input.ownedSourceIds);
          if (opts.fanOutSync) await opts.fanOutSync(input);
        },
      }),
      runtimeMutator: unused<RuntimeMutator>({
        bump: async (agentId, events) => {
          if (opts.fanOutPublish) await opts.fanOutPublish(agentId);
          for (const event of events)
            if (opts.fanOutEvent) await opts.fanOutEvent(agentId, event);
          return 0;
        },
        enqueueAfterCommit: async () => {},
      }),
    }),
    oauthFlow: unused(),
    oauthEngine: unused(),
    githubAppEngine: unused<GitHubAppEngine>(opts.githubAppEngine ?? {}),
    s3CredentialProbe: unused(),
    providerBalance: unused(),
    credentialProbe: { probe: async () => ({ status: "passed" }) },
    providerKeyProbe: { probe: async () => ({ ok: true }) },
    providerModelCatalog: opts.providerModelCatalog ?? unused(),
    oauthCallbackUrl: "https://example.com/callback",
    brandName: opts.brandName,
    connectionLock: opts.lock ?? keyedMutex(),
    resolveKbShare: unused(),
    curveBenderDeploymentKey: opts.curveBenderDeploymentKey ?? null,
    ...(opts.damKey ? { damKey: opts.damKey } : {}),
    mcpToolLister: opts.mcpToolLister ?? fakeMcpToolLister(),
    slackChannelLister: opts.slackChannelLister ?? fakeSlackChannelLister(),
  });
  return {
    svc,
    store,
    rows,
    grants,
    grantAccess,
    grantChannels,
    grantAnswers,
    grantOrigins,
    secrets,
    fannedOut,
    secretReads,
  };
}
