import {
  aliasForTemplateId,
  harnessCatalogOf,
  parseQualifiedModel,
  type ConnectionView,
  type DefaultKind,
  type SessionDefaultsView,
  type SessionPair,
} from "api-server-api";
import { trpcCall } from "../../shared/trpc/classify.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";

export interface DefaultMove {
  kind: DefaultKind;
  model: string | null;
  from: string;
  to: string | null;
  reason?: string;
}

const KINDS: readonly DefaultKind[] = ["chat", "channel", "scheduled"];

const sameModel = (a: string, b: string): boolean => {
  const x = parseQualifiedModel(a, { claudePrefix: true });
  const y = parseQualifiedModel(b, { claudePrefix: true });
  return (
    x !== null &&
    y !== null &&
    x.alias === y.alias &&
    x.upstreamId.toLowerCase() === y.upstreamId.toLowerCase()
  );
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: revoking a provider changes only the agent's
 * grants, so a saved default (chat, channel or scheduled) that names the
 * revoked Connection keeps naming it. Each such default moves to a provider
 * still granted with the same alias that offers its model; one that has not
 * listed its models yet counts, and the server refuses the move when the
 * harness cannot run it. A chat profile takes the agent's grant of its
 * template by itself, so it is never rewritten. Each move is reported from
 * the defaults read back after it, and one with nowhere to go has `to: null`,
 * for the caller to warn about.
 */
export async function moveDefaultsOffRevoked(
  trpc: TrpcClient,
  agentId: string,
  input: {
    before: SessionDefaultsView;
    revoked: ReadonlySet<string>;
    connections: readonly ConnectionView[];
    skip: ReadonlySet<DefaultKind>;
  },
): Promise<DefaultMove[]> {
  const stranded = KINDS.flatMap((kind) => {
    const pair = input.before[kind];
    return pair?.provider &&
      input.revoked.has(pair.provider) &&
      !input.skip.has(kind)
      ? [{ kind, pair, from: pair.provider }]
      : [];
  });
  if (stranded.length === 0) return [];
  const held = (pair: SessionPair | null | undefined): string | null =>
    pair?.provider && !input.revoked.has(pair.provider) ? pair.provider : null;

  const [after, granted] = await Promise.all([
    trpcCall(() => trpc.harnessConfig.sessionDefaults.query({ agentId })),
    trpcCall(async () =>
      (
        await trpc.connections.getAgentConnections.query({ agentId })
      ).connections.map((c) => c.connectionId),
    ),
  ]);
  const unread = !after.ok ? after.error : !granted.ok ? granted.error : null;
  if (!after.ok || !granted.ok)
    return stranded.map(({ kind, pair, from }) => ({
      kind,
      model: pair.model,
      from,
      to: null,
      reason: `could not read the agent's defaults: ${unread?.reason}`,
    }));

  const refused = new Map<DefaultKind, string>();
  for (const { kind, pair, from } of stranded) {
    if (held(after.value[kind]) !== null) continue;
    if (kind === "chat" && input.before.chatProfileId !== null) {
      refused.set(
        kind,
        "it runs a profile, whose provider is not granted; pick another with --profile",
      );
      continue;
    }
    const alias =
      aliasForTemplateId(
        input.connections.find((c) => c.id === from)?.templateId ?? "",
      ) ?? parseQualifiedModel(pair.model, { claudePrefix: true })?.alias;
    const found = alias
      ? await replacementFor(trpc, agentId, pair, alias, granted.value)
      : { to: null };
    if (found.to === null) {
      if (found.reason) refused.set(kind, found.reason);
      continue;
    }
    const to = found.to;
    const saved = await trpcCall(() =>
      trpc.harnessConfig.rememberSessionPair.mutate({
        agentId,
        kind,
        ...pair,
        provider: to,
      }),
    );
    if (!saved.ok) refused.set(kind, saved.error.reason);
  }

  const final = await trpcCall(() =>
    trpc.harnessConfig.sessionDefaults.query({ agentId }),
  );
  return stranded.map(({ kind, pair, from }) => {
    const to = final.ok ? held(final.value[kind]) : null;
    const reason =
      refused.get(kind) ??
      (final.ok
        ? undefined
        : `could not read the agent's defaults: ${final.error.reason}`);
    return {
      kind,
      model: pair.model,
      from,
      to,
      ...(to === null && reason !== undefined && { reason }),
    };
  });
}

async function replacementFor(
  trpc: TrpcClient,
  agentId: string,
  pair: SessionPair,
  alias: string,
  granted: readonly string[],
): Promise<{ to: string | null; reason?: string }> {
  const catalog = await trpcCall(async () =>
    harnessCatalogOf(
      await trpc.connections.agentCatalog.query({ agentId }),
      pair.harness,
    ),
  );
  if (!catalog.ok)
    return {
      to: null,
      reason: `could not read the agent's models: ${catalog.error.reason}`,
    };
  const model = pair.model;
  return {
    to:
      catalog.value.providers.find(
        (p) =>
          granted.includes(p.connectionId) &&
          p.alias === alias &&
          p.status !== "unsupported" &&
          (model === null ||
            p.status !== "listed" ||
            p.models.some((m) => sameModel(m.name, model))),
      )?.connectionId ?? null,
  };
}
