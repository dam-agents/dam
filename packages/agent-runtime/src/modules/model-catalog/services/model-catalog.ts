import {
  aliasForTemplateId,
  displayNameForTemplate,
  forHarness,
  inHouseModels,
  layerMetadata,
  listingForTemplate,
  modelDialect,
  nativeListingForTemplate,
  nativePinOf,
  parseQualifiedModel,
  PROVIDER_ALIASES,
  PROVIDER_DIALECTS,
  providerTypeForTemplateId,
  renderName,
  servesHarness,
  withNativePin,
  type CatalogEntry,
  type CatalogProvider,
  type DiscoveredModel,
  type ListingFailure,
  type ModelDiscovery,
  type PriceTable,
  type ProviderListingStatus,
} from "api-server-api";
import { z } from "zod";
import { join } from "node:path";
import type {
  CatalogModelView,
  CatalogProviderView,
  HarnessCatalogView,
} from "agent-runtime-api";
import { openJsonFile } from "../../../core/document-store.js";
import type { ModelRouterBinding } from "../../runtime-channel/manifest.js";
import {
  bareModelName,
  failedBareListingFor,
  failedListingFor,
} from "../domain/listing-failure.js";
import type { RuntimeEnvState } from "../../runtime-channel/infrastructure/env-state-store.js";

const REFRESH_MS = 30 * 60_000;
const RETRY_INITIAL_MS = 2_000;
const RETRY_MAX_MS = 5 * 60_000;
const SPAWN_WAIT_RETRY_MS = 1_000;
const NUDGE_WINDOW_MS = 2_000;
/* UNIT_BOUNDARY_DESCRIPTION: how long after a Connection is granted, or gets a new key, a listing it is refused is read as a key the agent's gateway does not hold yet. A grant rolls the gateway, and the old pod sends the new Connection's placeholder upstream as it is, so the provider answers 401 until the new pod serves; a replaced key reaches a running gateway seconds after the event. */
const KEY_SETTLE_MS = 30_000;
const CACHE_MAX_BYTES = 8 * 1024 * 1024;

interface NativeListing {
  status: ProviderListingStatus;
  listedAt: string | null;
  ids: string[];
  failed: boolean;
}

const listingStatus = z.enum(["listed", "unavailable", "unsupported"]);
const metadataSource = z.enum(["provider", "table", "known", "preset", "none"]);

const cachedCatalog = z.object({
  version: z.literal(1),
  providers: z.array(
    z.object({
      connectionId: z.string(),
      alias: z.enum(PROVIDER_ALIASES),
      template: z.string(),
      displayName: z.string(),
      dialects: z.array(modelDialect),
      harnesses: z.array(z.string()).optional(),
      status: listingStatus,
      listedAt: z.string().nullable(),
      entries: z.array(
        z.object({
          name: z.string(),
          alias: z.enum(PROVIDER_ALIASES),
          connectionId: z.string(),
          template: z.string(),
          upstreamId: z.string(),
          dialects: z.array(modelDialect),
          harnesses: z.array(z.string()).optional(),
          metadata: z.object({
            contextWindow: z.number().nullable(),
            maxOutputTokens: z.number().nullable(),
            reasoning: z.boolean().nullable(),
            vision: z.boolean().nullable(),
            cacheControl: z.literal("anthropic").nullable(),
            thinkingFormat: z.literal("zai").nullable(),
            thinkingLevelMap: z
              .record(z.string(), z.string().nullable())
              .nullable()
              .optional(),
            prices: z
              .object({
                inputPerToken: z.number(),
                outputPerToken: z.number(),
                cacheReadPerToken: z.number().nullable(),
                cacheWritePerToken: z.number().nullable(),
              })
              .nullable(),
            source: z.object({
              limits: metadataSource,
              prices: metadataSource,
            }),
          }),
        }),
      ),
    }),
  ),
  native: z.record(
    z.string(),
    z.object({
      status: listingStatus,
      listedAt: z.string().nullable(),
      ids: z.array(z.string()),
      failed: z.boolean(),
    }),
  ),
});

interface CatalogCache {
  version: 1;
  providers: CatalogProvider[];
  native: Record<string, NativeListing>;
}

export interface ModelCatalog {
  providers(): CatalogProvider[];
  entries(): CatalogEntry[];
  forHarness(harness: string): CatalogEntry[];
  resolve(name: string, harness?: string): CatalogEntry | null;
  view(harness: string): HarnessCatalogView;
  /* UNIT_BOUNDARY_DESCRIPTION: why the provider behind a model failed its last listing and does not hold that model, so a turn on it cannot run; with no model, or a bare one, only a sole provider that could serve the harness. Null when the model is served, nothing is known, another provider could serve it, or the provider is merely unreachable while this boot is still listing. A key the gateway does not hold yet is named as such, so a turn can wait for it rather than be refused. */
  listingFailureOf(
    harness: string,
    model: string | null,
  ): { displayName: string; failure: ListingFailure } | null;
  listed(): Promise<void>;
  settled(): Promise<void>;
  refresh(): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: lists again after a Connection's key was replaced. The env does not change, since it holds only placeholders, and the gateway takes the key seconds later, so a spawn wait that gave up on that Connection waits for it again, and a refusal meanwhile does not judge the new key. */
  refreshForCredentialChange(connectionId: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: brings the next listing of a failed provider forward, without opening the spawn wait and without multiplying listings when refusals come in a burst: one nudge per window, and the retry delay starts over. */
  retrySoon(): void;
  refreshForEnvChange(): Promise<void>;
  onChange(listener: () => void): () => void;
  start(): void;
  stop(): void;
}

export interface ModelCatalogDeps {
  envState: () => RuntimeEnvState;
  envReady: () => boolean;
  discover: ModelDiscovery;
  harnesses: Readonly<Record<string, ModelRouterBinding | undefined>>;
  table: PriceTable;
  log: (msg: string) => void;
  /* UNIT_BOUNDARY_DESCRIPTION: set on a Restricted Agent, whose egress gate refuses every other model. The catalog then holds In-house Models alone, by the same verdict on the same listing as the pickers, so no automatic pick, harness default or router route names a model that is refused. */
  inHouseOnly?: boolean;
  cachePath?: string;
  refreshMs?: number;
  retryMs?: { initial: number; max: number };
  spawnWaitMs: number;
  now?: () => Date;
}

/* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent keeps its list in a file of its own, so a list kept before it held In-house Models alone is never restored. */
export function modelCatalogCachePath(
  agentHome: string,
  inHouseOnly = false,
): string {
  return join(
    agentHome,
    ".platform",
    inHouseOnly ? "model-catalog-in-house.json" : "model-catalog.json",
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the one list of models an Agent can run, built
 * per granted provider Connection, which the Model Router routes by, the
 * harness catalogs and the picker are rendered from, and spend is priced by.
 * A listing that fails keeps the Connection's last good list, so a provider
 * outage hides nothing that was known, and keeps in memory why it failed (a
 * key the provider rejects, or will not let list) until a listing succeeds;
 * the disk document keeps no reason, so a restored catalog knows none. The list
 * the agent last routed on is
 * kept on its home volume as a versioned document whose schema restates these
 * types, so a cache another shape wrote is dropped rather than trusted, and a
 * boot whose env rail is already there restores it for the Connections the env
 * still grants: the default harness reads its models and their windows at
 * listen instead of after discovery through a gateway pod that is still coming
 * up. The rebuild that follows replaces it, and the listeners hear only about
 * what a reader or a harness reads at spawn — a model's name and window, a
 * provider's status — never a listing time, so a rebuild that finds the
 * restored catalog unchanged notifies nobody. A rebuild an env change starts
 * holds the harness that change recycles until it lands, so one boot settles
 * into one harness. A refresh from outside also holds the next spawn until
 * every granted Connection has a list, from this boot or kept, for at most the
 * spawn wait. Meanwhile it retries a failed listing every second. A harness
 * that starts without the list is recycled when the list lands, and that
 * recycle drops every client connected to it. A Connection a spawn wait gave
 * up on holds no later spawn until its own env changes, so a key that never
 * lists costs one wait, not one on every env change. A Connection an env change
 * granted or changed, or whose key was replaced, is refused by its provider
 * until the gateway holds its key, so for a while after that a 401 or 403 is
 * kept as a key still pending and retried every second, and only a refusal
 * after that while names the key.
 */
export function createModelCatalog(deps: ModelCatalogDeps): ModelCatalog {
  const now = deps.now ?? (() => new Date());
  const retryMs = deps.retryMs ?? {
    initial: RETRY_INITIAL_MS,
    max: RETRY_MAX_MS,
  };
  let providers: CatalogProvider[] = [];
  let native = new Map<string, NativeListing>();
  const listeners = new Set<() => void>();
  let inFlight: Promise<void> | null = null;
  let again = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let retryDelay = retryMs.initial;
  const layerPrints = new Map<string, string>();
  const keyChangedAt = new Map<string, number>();
  let envSeen = false;
  const cache =
    deps.cachePath === undefined
      ? null
      : openJsonFile<CatalogCache | null>(deps.cachePath, {
          schema: cachedCatalog.nullable(),
          initial: () => null,
          maxBytes: CACHE_MAX_BYTES,
        });
  let cachedPrint: string | null = null;

  /**
   * UNIT_BOUNDARY_DESCRIPTION: what is known of a provider Connection from
   * its env layer alone, before any listing: enough for a harness process
   * spawned on a fresh machine to be pointed at the router (the env rail and the
   * first trigger arrive together, ahead of the first listing).
   */
  const describe = (layer: RuntimeEnvState["providers"][number]) => {
    const template = layer.template ?? "";
    const alias = aliasForTemplateId(template);
    const type = providerTypeForTemplateId(template);
    const listing = listingForTemplate(template);
    const base = {
      connectionId: layer.id,
      template,
      alias: alias ?? ("ibm" as const),
      displayName: displayNameForTemplate(template) || template || layer.id,
      dialects: alias ? PROVIDER_DIALECTS[alias] : [],
      ...(listing?.harnesses && { harnesses: listing.harnesses }),
    };
    const supported =
      !!alias && !!type && !!listing && base.dialects.length > 0;
    return { base, alias, listing, supported };
  };

  const unlisted = (
    layer: RuntimeEnvState["providers"][number],
  ): CatalogProvider => {
    const { base, supported } = describe(layer);
    return {
      ...base,
      status: supported ? "unavailable" : "unsupported",
      listedAt: null,
      entries: [],
    };
  };

  const keySettling = (connectionId: string): boolean => {
    const at = keyChangedAt.get(connectionId);
    return at !== undefined && now().getTime() - at < KEY_SETTLE_MS;
  };

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a 401 or 403 is a rejected key only once the
   * gateway has had the time to take the Connection's key; before that it is
   * the gateway still sending the placeholder, and the key is not judged.
   */
  const failureOf = (
    connectionId: string,
    httpStatus: number | undefined,
  ): ListingFailure =>
    httpStatus === 401 || httpStatus === 403
      ? keySettling(connectionId)
        ? { kind: "key-pending" }
        : { kind: "rejected-key", httpStatus }
      : { kind: "unreachable" };

  /**
   * UNIT_BOUNDARY_DESCRIPTION: notes the Connections an env change granted or
   * changed, which the gateway takes only after it rolls. The first env of a
   * boot changes nothing: the gateway that boot reaches already holds what
   * that env grants.
   */
  const noteLayers = (state: RuntimeEnvState): void => {
    const ids = new Set(state.providers.map((l) => l.id));
    for (const id of layerPrints.keys())
      if (!ids.has(id)) {
        layerPrints.delete(id);
        keyChangedAt.delete(id);
      }
    for (const layer of state.providers) {
      const print = JSON.stringify([layer.template ?? null, layer.env]);
      if (envSeen && layerPrints.get(layer.id) !== print)
        keyChangedAt.set(layer.id, now().getTime());
      layerPrints.set(layer.id, print);
    }
    envSeen = true;
  };

  const listProvider = async (
    layer: RuntimeEnvState["providers"][number],
    previous: CatalogProvider | undefined,
  ): Promise<CatalogProvider> => {
    const { base, alias, listing, supported } = describe(layer);
    if (!supported || !alias || !listing) return unlisted(layer);
    const env = {
      ...(listing.defaultBase && {
        [listing.spec.urlEnv[0]]: listing.defaultBase,
      }),
      ...layer.env,
    };
    const outcome = await deps.discover(listing.spec, env);
    if (outcome.status !== "observed") {
      const httpStatus =
        "httpStatus" in outcome ? outcome.httpStatus : undefined;
      deps.log(
        `[model-catalog] ${alias} (${layer.id}): listing ${outcome.status}${httpStatus === undefined ? "" : ` (HTTP ${httpStatus})`}${previous?.entries.length ? `; keeping ${previous.entries.length} known model(s)` : ""}`,
      );
      return {
        ...base,
        status: "unavailable",
        listedAt: previous?.listedAt ?? null,
        listingFailure: failureOf(layer.id, httpStatus),
        entries: previous?.entries ?? [],
      };
    }
    const discovered: DiscoveredModel[] =
      outcome.entries ??
      outcome.models.map((m) => ({ id: m.value, name: m.value }));
    /* UNIT_BOUNDARY_DESCRIPTION: a listing that carries no model info judges nothing, so what the last one said stands. With nothing to go by, the provider counts as not listed yet and is asked again, rather than as one that serves no In-house Model. */
    const judged =
      !deps.inHouseOnly ||
      inHouseModels.wholeProvider(base.template) ||
      discovered.some((m) => m.vllmUpstream !== undefined);
    const knownInHouse = new Set(previous?.entries.map((e) => e.upstreamId));
    if (!judged && knownInHouse.size === 0) return unlisted(layer);
    const entries: CatalogEntry[] = discovered
      .filter(
        (m) =>
          !deps.inHouseOnly ||
          inHouseModels.includes(
            base.template,
            judged ? m.vllmUpstream : knownInHouse.has(m.id),
          ),
      )
      .filter((m) => listing.keep?.(m.id) ?? true)
      .map((m) => ({
        name: renderName({ alias, upstreamId: m.id }, undefined),
        alias,
        connectionId: layer.id,
        template: base.template,
        upstreamId: m.id,
        dialects: base.dialects,
        ...(base.harnesses && { harnesses: base.harnesses }),
        metadata: layerMetadata({
          upstreamId: m.id,
          provider: listing.prices
            ? { ...m.info, prices: listing.prices }
            : (m.info ?? null),
          table: deps.table,
          presetEnv: layer.env,
        }),
      }));
    deps.log(
      `[model-catalog] ${alias} (${layer.id}): ${entries.length} model(s)`,
    );
    return {
      ...base,
      status: "listed",
      listedAt: now().toISOString(),
      entries,
    };
  };

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a Connection the router never fronts is listed
   * only for a harness that runs it natively on the models it lists (Pi on
   * Bedrock); a harness that names its own models there needs no listing. A
   * failed listing keeps the last good one, and with a pinned model counts as
   * listed, since the pin runs whether or not the key may list.
   */
  const nativeListingOf = (template: string) =>
    Object.values(deps.harnesses).some(
      (b) =>
        b?.native?.models === "listed" && b.native.templates.includes(template),
    )
      ? nativeListingForTemplate(template)
      : null;

  const listNative = async (
    layer: RuntimeEnvState["providers"][number],
    previous: NativeListing | undefined,
  ): Promise<NativeListing | null> => {
    const listing = nativeListingOf(layer.template ?? "");
    if (!listing) return null;
    const pin = nativePinOf(layer.template ?? "", layer.env);
    const outcome = await deps.discover(listing.spec, layer.env);
    if (outcome.status !== "observed") {
      deps.log(
        `[model-catalog] ${layer.template} (${layer.id}): native listing ${outcome.status}${previous?.ids.length ? `; keeping ${previous.ids.length} known model(s)` : ""}`,
      );
      return {
        status: pin ? "listed" : "unavailable",
        listedAt: previous?.listedAt ?? null,
        ids: withNativePin(previous?.ids ?? [], pin),
        failed: outcome.status === "unavailable",
      };
    }
    const ids = (
      outcome.entries ?? outcome.models.map((m) => ({ id: m.value }))
    )
      .map((m) => m.id)
      .filter((id) => listing.keep?.(id) ?? true);
    deps.log(
      `[model-catalog] ${layer.template} (${layer.id}): ${ids.length} native model(s)`,
    );
    return {
      status: "listed",
      listedAt: now().toISOString(),
      ids: withNativePin(ids, pin),
      failed: false,
    };
  };

  let markListed: () => void = () => {};
  const firstListing = new Promise<void>((resolve) => {
    markListed = resolve;
  });
  let spawnGate: Promise<void> | null = null;
  let spawnWait: { done: Promise<void>; close: () => void } | null = null;
  /** UNIT_BOUNDARY_DESCRIPTION: the Connections a spawn wait ran out on, each with the env it had then. */
  const gaveUp = new Map<string, string>();

  const cacheDocument = (): CatalogCache => ({
    version: 1,
    providers: providers.map(
      ({ listingFailure: _failure, ...kept }): CatalogProvider => kept,
    ),
    native: Object.fromEntries(native),
  });

  const restore = (): void => {
    const cached = cache?.read();
    if (!cached || !deps.envReady()) return;
    const granted = new Set(deps.envState().providers.map((l) => l.id));
    providers = cached.providers.filter((p) => granted.has(p.connectionId));
    native = new Map(
      Object.entries(cached.native).filter(([id]) => granted.has(id)),
    );
    cachedPrint = JSON.stringify(cacheDocument());
    markListed();
  };

  const writeCache = (): void => {
    if (!cache) return;
    const document = cacheDocument();
    const print = JSON.stringify(document);
    if (print === cachedPrint || print.length > CACHE_MAX_BYTES) return;
    cachedPrint = print;
    try {
      cache.write(document);
    } catch (err) {
      deps.log(
        `[model-catalog] catalog not kept on disk: ${(err as Error).message}`,
      );
    }
  };

  restore();

  /**
   * UNIT_BOUNDARY_DESCRIPTION: what a reader of the catalog sees, pending
   * Connections included. The reason a listing failed is in it, so a waiter
   * hears the first 401 a provider answers even though the status and models
   * it sees are the same as an unlisted one; a harness reads only models, so
   * nothing recycles on a failure that leaves them as they were.
   */
  const fingerprint = (): string =>
    JSON.stringify(
      withPending().map((p) => {
        const listing = native.get(p.connectionId);
        return [
          p.connectionId,
          p.status,
          p.listingFailure ?? null,
          p.entries.map((e) => [e.name, e.metadata.contextWindow]),
          listing ? [listing.status, listing.ids] : null,
        ];
      }),
    );

  const rebuild = async (): Promise<void> => {
    if (!deps.envReady()) return;
    const state = deps.envState();
    noteLayers(state);
    const known = new Map(providers.map((p) => [p.connectionId, p]));
    const [next, nextNative] = await Promise.all([
      Promise.all(
        state.providers.map((layer) =>
          listProvider(layer, known.get(layer.id)),
        ),
      ),
      Promise.all(
        state.providers.map(
          async (layer) =>
            [layer.id, await listNative(layer, native.get(layer.id))] as const,
        ),
      ),
    ]);
    const before = fingerprint();
    providers = next;
    native = new Map(
      nextNative.flatMap(([id, listing]) => (listing ? [[id, listing]] : [])),
    );
    markListed();
    if (before !== fingerprint()) for (const listener of listeners) listener();
    const unlisted = new Set(unlistedConnections());
    for (const id of gaveUp.keys()) if (!unlisted.has(id)) gaveUp.delete(id);
    if (!someConnectionAwaited()) closeSpawnWait();
    scheduleRetry();
    writeCache();
  };

  const unlistedConnections = (): string[] => {
    if (!deps.envReady()) return [];
    const unlisted = new Set(
      withPending()
        .filter((p) => p.status === "unavailable" && p.entries.length === 0)
        .map((p) => p.connectionId),
    );
    for (const layer of deps.envState().providers) {
      if (!nativeListingOf(layer.template ?? "")) continue;
      const listing = native.get(layer.id);
      if (!listing || (listing.failed && listing.ids.length === 0))
        unlisted.add(layer.id);
    }
    return [...unlisted];
  };

  const layerPrint = (id: string): string => {
    const layer = deps.envState().providers.find((l) => l.id === id);
    return JSON.stringify([layer?.template ?? null, layer?.env ?? null]);
  };

  /**
   * UNIT_BOUNDARY_DESCRIPTION: whether a Connection the spawn waits for has no
   * list yet. One a wait already gave up on, with the env it has now, is not
   * waited for again: a key that never lists would otherwise hold every
   * harness an env change recycles for the whole wait.
   */
  const someConnectionAwaited = (): boolean =>
    unlistedConnections().some((id) => gaveUp.get(id) !== layerPrint(id));

  const giveUpSpawnWait = (): void => {
    for (const id of unlistedConnections()) gaveUp.set(id, layerPrint(id));
    closeSpawnWait();
  };

  const openSpawnWait = (): void => {
    if (spawnWait || !someConnectionAwaited()) return;
    let release = (): void => {};
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    const limit = setTimeout(giveUpSpawnWait, deps.spawnWaitMs);
    limit.unref?.();
    spawnWait = {
      done,
      close: () => {
        clearTimeout(limit);
        release();
      },
    };
  };

  const closeSpawnWait = (): void => {
    spawnWait?.close();
    spawnWait = null;
  };

  const scheduleRetry = (): void => {
    const unavailable =
      providers.some((p) => p.status === "unavailable") ||
      [...native.values()].some((l) => l.failed);
    const fast =
      spawnWait !== null ||
      providers.some((p) => p.listingFailure?.kind === "key-pending");
    if (retry) {
      clearTimeout(retry);
      retry = null;
    }
    if (!unavailable || timer === null) {
      retryDelay = retryMs.initial;
      return;
    }
    retry = setTimeout(
      () => {
        retry = null;
        void run();
      },
      fast ? SPAWN_WAIT_RETRY_MS : retryDelay,
    );
    retry.unref?.();
    if (!fast) retryDelay = Math.min(retryDelay * 2, retryMs.max);
  };

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a refresh asked from outside follows a change
   * (a grant reaching the machine, which also restarts the owner's
   * gateway pod), so its failures retry from the shortest delay again.
   */
  const refresh = (): Promise<void> => {
    retryDelay = retryMs.initial;
    openSpawnWait();
    return run();
  };

  const refreshForCredentialChange = (connectionId: string): Promise<void> => {
    gaveUp.delete(connectionId);
    keyChangedAt.set(connectionId, now().getTime());
    return refresh();
  };

  const refreshForEnvChange = (): Promise<void> => {
    const started = refresh();
    const gate = started.finally(() => {
      if (spawnGate === gate) spawnGate = null;
    });
    spawnGate = gate;
    return started;
  };

  /**
   * UNIT_BOUNDARY_DESCRIPTION: the listing a refusal nudges, at most once per
   * window, so a person retrying a refused send cannot turn the retry loop
   * into a flood of listings against a provider that already said no.
   */
  let nudgedAt: number | null = null;

  const retrySoon = (): void => {
    const at = now().getTime();
    if (nudgedAt !== null && at - nudgedAt < NUDGE_WINDOW_MS) return;
    nudgedAt = at;
    retryDelay = retryMs.initial;
    void run();
  };

  const run = (): Promise<void> => {
    if (inFlight) {
      again = true;
      return inFlight;
    }
    inFlight = (async () => {
      do {
        again = false;
        try {
          await rebuild();
        } catch (err) {
          deps.log(`[model-catalog] rebuild failed: ${(err as Error).message}`);
        }
      } while (again);
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const entries = (): CatalogEntry[] => providers.flatMap((p) => p.entries);

  const modelView = (e: CatalogEntry): CatalogModelView => ({
    name: e.name,
    upstreamId: e.upstreamId,
    contextWindow: e.metadata.contextWindow,
    maxOutputTokens: e.metadata.maxOutputTokens,
    reasoning: e.metadata.reasoning,
    vision: e.metadata.vision,
    prices: e.metadata.prices,
    source: e.metadata.source,
  });

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a model the harness runs natively on a
   * Connection the router never fronts is offered and validated like any
   * catalog model, but it is not a catalog entry, so the router can never
   * route it.
   */
  const nativeModelView = (
    alias: CatalogEntry["alias"],
    upstreamId: string,
    binding: ModelRouterBinding | undefined,
  ): CatalogModelView => ({
    name: renderName({ alias, upstreamId }, binding),
    upstreamId,
    contextWindow: null,
    maxOutputTokens: null,
    reasoning: null,
    vision: null,
    prices: null,
    source: { limits: "none", prices: "none" },
  });

  const withPending = (): CatalogProvider[] => {
    if (!deps.envReady()) return providers;
    const known = new Set(providers.map((p) => p.connectionId));
    const pending = deps
      .envState()
      .providers.filter((l) => !known.has(l.id))
      .map(unlisted);
    return pending.length > 0 ? [...providers, ...pending] : providers;
  };

  return {
    providers: withPending,
    listed: () => firstListing,
    settled: async () => {
      await firstListing;
      while (spawnWait || spawnGate) await (spawnWait?.done ?? spawnGate);
    },
    entries,
    forHarness: (harness) =>
      forHarness(entries(), harness, deps.harnesses[harness]),
    resolve: (name, harness) => {
      const binding = harness ? deps.harnesses[harness] : undefined;
      const parsed = parseQualifiedModel(name, {
        claudePrefix: binding?.namePrefix === "claude/",
      });
      if (!parsed) return null;
      const wanted = parsed.upstreamId.toLowerCase();
      return (
        entries().find(
          (e) => e.alias === parsed.alias && e.upstreamId === parsed.upstreamId,
        ) ??
        entries().find(
          (e) =>
            e.alias === parsed.alias && e.upstreamId.toLowerCase() === wanted,
        ) ??
        null
      );
    },
    listingFailureOf: (harness, model) => {
      const known = withPending();
      const binding = deps.harnesses[harness];
      const parsed =
        model === null
          ? null
          : parseQualifiedModel(model, { claudePrefix: true });
      const eligible =
        binding === undefined
          ? []
          : known.filter((p) => servesHarness(p, harness, binding));
      const failed =
        parsed !== null
          ? failedListingFor(known, parsed.alias, parsed.upstreamId)
          : eligible.length === 1
            ? model === null
              ? (eligible[0] ?? null)
              : failedBareListingFor(eligible[0], bareModelName(model, binding))
            : null;
      const failure = failed?.listingFailure;
      if (failure === undefined) return null;
      if (
        failure.kind === "unreachable" &&
        (spawnWait !== null || spawnGate !== null)
      )
        return null;
      return { displayName: failed!.displayName, failure };
    },
    view: (harness): HarnessCatalogView => {
      const binding = deps.harnesses[harness];
      return {
        harness,
        routed: binding !== undefined,
        providers: withPending().map((p): CatalogProviderView => {
          const own = binding?.native?.templates.includes(p.template)
            ? binding.native.models
            : null;
          const base = {
            connectionId: p.connectionId,
            alias: p.alias,
            template: p.template,
            displayName: p.displayName,
          };
          if (own === null)
            return {
              ...base,
              status:
                binding && !servesHarness(p, harness, binding)
                  ? "unsupported"
                  : p.status,
              listedAt: p.listedAt,
              native: false,
              models: forHarness(p.entries, harness, binding).map(modelView),
            };
          const listing: NativeListing =
            own === "listed"
              ? (native.get(p.connectionId) ?? {
                  status: "unavailable",
                  listedAt: null,
                  ids: [],
                  failed: false,
                })
              : {
                  status: "listed",
                  listedAt: p.listedAt,
                  ids: own,
                  failed: false,
                };
          return {
            ...base,
            status: listing.status,
            listedAt: listing.listedAt,
            native: true,
            models: listing.ids.map((id) =>
              nativeModelView(p.alias, id, binding),
            ),
          };
        }),
      };
    },
    refresh,
    refreshForCredentialChange,
    retrySoon,
    refreshForEnvChange,
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: () => {
      if (timer) return;
      timer = setInterval(() => void run(), deps.refreshMs ?? REFRESH_MS);
      timer.unref?.();
      scheduleRetry();
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
      if (retry) clearTimeout(retry);
      retry = null;
      nudgedAt = null;
      closeSpawnWait();
    },
  };
}
