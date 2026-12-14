import type {
  Connection,
  Contribution,
  DerivedCredential,
} from "api-server-api";
import type { XactLock } from "./core/xact-lock.js";
import type { ConnectionTemplateRegistry } from "./modules/connections/domain/connection-template.js";
import {
  connectionSecretAnnotations,
  sdsFileKeyForHost,
} from "./modules/connections/domain/connection-sds.js";
import { GITHUB_FAMILY } from "./modules/connections/domain/families.js";
import type { ConnectionsRepository } from "./modules/connections/infrastructure/connections-repository.js";
import type { ContributionFanOut } from "./modules/connections/services/contribution-fanout.js";
import { gitHubAppMintLockKey } from "./modules/connections/services/github-app.js";
import { connectionRefreshLockKey } from "./modules/connections/services/oauth-refresh.js";
import type { SecretStore } from "./modules/secret-store/index.js";

export interface GitHubHostsBackfillDeps {
  templates: ConnectionTemplateRegistry;
  repo: Pick<
    ConnectionsRepository,
    | "listOwnersOfTemplate"
    | "listByOwner"
    | "getById"
    | "updateContributions"
    | "listAgentsForConnection"
    | "listConnectionsForAgent"
  >;
  secretStore: Pick<SecretStore, "storeId" | "get" | "put">;
  connectionLock: XactLock;
  fanOut: ContributionFanOut;
  dryRun: boolean;
}

export interface BackfilledConnection {
  id: string;
  owner: string;
  templateId: string;
  hosts: string[];
  secret: boolean;
  agents: string[];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the one-off backfill an operator runs once after
 * an upgrade whose github.com Templates inject on a new host, such as
 * `uploads.github.com` where gh's `--attach` uploads. A Connection keeps the
 * injections it was made with, in its row and in its Secret, whose
 * `injection-hosts` annotation is what the gateway renders a chain from, so the
 * Template alone never reaches it. For each github.com Connection that lacks
 * an injection of its Template, it writes the Secret again with the host's SDS
 * file, a copy of the file of an injection with the same header format and so
 * the same token, and the new annotation, then adds the injection to the row,
 * then delivers to every Agent that holds it, which gives the Agent the egress
 * rule for the host. A parent's own Secret, which holds the refresh token or
 * the App's key and which a Connection that predates the split shares, is not
 * written; its row gets the injection, since the Connections made from it and
 * the tokens of its grants copy its contributions, and so does the Secret of
 * each token of its grants, which the gateway of every Agent holding the parent
 * mounts, and those Agents are delivered to. Each Connection
 * is written under the lock its token writers hold, the GitHub App mint lock
 * for an installation's Connection and the refresh lock for any other, and
 * under its parent's lock of the same kind first, so the Secret it reads is
 * never older than the one it writes back. A rerun finds nothing to do; a dry
 * run reads and reports, and writes nothing.
 */
export async function backfillGitHubHosts(
  deps: GitHubHostsBackfillDeps,
): Promise<BackfilledConnection[]> {
  const gitHubTemplates = deps.templates
    .list()
    .filter((t) => t.family?.id === GITHUB_FAMILY.id);
  const owners = new Set(
    (
      await Promise.all(
        gitHubTemplates.map((t) => deps.repo.listOwnersOfTemplate(t.id)),
      )
    ).flat(),
  );
  const done: BackfilledConnection[] = [];
  for (const owner of [...owners].sort()) {
    const owned = await deps.repo.listByOwner(owner);
    const ownedIds = new Set(owned.map((c) => c.id));
    for (const conn of owned) {
      const template = gitHubTemplates.find((t) => t.id === conn.templateId);
      if (!template) continue;
      if (
        missingInjections(conn.contributions, template.contributions).length ===
        0
      )
        continue;
      const lockKey =
        conn.auth.kind === "github-app"
          ? gitHubAppMintLockKey
          : connectionRefreshLockKey;
      const add = () =>
        deps.connectionLock(lockKey(conn.id), () =>
          addInjections(deps, conn.id, template.contributions),
        );
      const changed = conn.parentId
        ? await deps.connectionLock(lockKey(conn.parentId), add)
        : await add();
      if (!changed) continue;
      const agents = await deps.repo.listAgentsForConnection(conn.id);
      if (!deps.dryRun) {
        for (const agentId of agents)
          await deps.connectionLock(`agent:connections:${agentId}`, async () =>
            deps.fanOut.apply({
              agentId,
              ownerId: owner,
              grantedConnections:
                await deps.repo.listConnectionsForAgent(agentId),
              allOwnerConnectionIds: ownedIds,
            }),
          );
      }
      done.push({
        id: conn.id,
        owner,
        templateId: conn.templateId,
        hosts: changed.hosts,
        secret: changed.secret,
        agents,
      });
    }
  }
  return done;
}

async function addInjections(
  deps: GitHubHostsBackfillDeps,
  id: string,
  templateContributions: readonly Contribution[],
): Promise<{
  connection: Connection;
  hosts: string[];
  secret: boolean;
} | null> {
  const fresh = await deps.repo.getById(id);
  if (!fresh) return null;
  const added = missingInjections(fresh.contributions, templateContributions);
  if (added.length === 0) return null;
  const hosts = added.flatMap((c) =>
    c.kind === "egress-inject" ? [c.host] : [],
  );
  const contributions = [...fresh.contributions, ...added];
  const own = fresh.isParent ? null : secretPathOf(fresh.auth);
  const targets = [
    ...(own ? [{ path: own, derivedKey: undefined }] : []),
    ...derivedOf(fresh.auth).map((d) => ({
      path: d.valueRef.path,
      derivedKey: d.key,
    })),
  ];
  const read = await Promise.all(
    targets.map(async (t) => ({
      ...t,
      fields: await deps.secretStore.get({
        storeId: deps.secretStore.storeId,
        path: t.path,
      }),
    })),
  );
  const secret = read.some((t) => t.fields !== null);
  if (deps.dryRun) return { connection: fresh, hosts, secret };
  for (const { path, derivedKey, fields } of read) {
    if (!fields) continue;
    await deps.secretStore.put(
      { storeId: deps.secretStore.storeId, path, field: "" },
      { ...fields, ...copiedSdsFields(fresh.contributions, added, fields) },
      {
        owner: fresh.ownerId,
        purpose: `connection:${fresh.templateId}`,
        extraLabels: {
          "agent-platform.ai/secret-type":
            derivedKey === undefined ? "connection" : "connection-derived",
          "agent-platform.ai/connection": fresh.id,
          ...(derivedKey === undefined
            ? {}
            : { "agent-platform.ai/derived-key": derivedKey }),
        },
        extraAnnotations: connectionSecretAnnotations(contributions, []),
      },
    );
  }
  await deps.repo.updateContributions(id, contributions);
  return { connection: { ...fresh, contributions }, hosts, secret };
}

/* UNIT_BOUNDARY_DESCRIPTION: the tokens a GitHub parent keeps for its grants, each in a Secret of its own that the gateways of the Agents holding the parent mount. */
function derivedOf(auth: Connection["auth"]): DerivedCredential[] {
  return auth.kind === "oauth" || auth.kind === "github-app"
    ? (auth.derived ?? [])
    : [];
}

function missingInjections(
  have: readonly Contribution[],
  template: readonly Contribution[],
): Contribution[] {
  const hosts = new Set(
    have.filter((c) => c.kind === "egress-inject").map((c) => c.host),
  );
  return template.filter(
    (c) => c.kind === "egress-inject" && !hosts.has(c.host),
  );
}

function copiedSdsFields(
  current: readonly Contribution[],
  added: readonly Contribution[],
  fields: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of added) {
    if (c.kind !== "egress-inject" || c.queryParamName) continue;
    const twin = current.find(
      (e) =>
        e.kind === "egress-inject" &&
        !e.queryParamName &&
        e.valueFormat === c.valueFormat &&
        e.encoding === c.encoding &&
        fields[sdsFileKeyForHost(e.host)] !== undefined,
    );
    if (twin?.kind !== "egress-inject") continue;
    out[sdsFileKeyForHost(c.host)] = fields[sdsFileKeyForHost(twin.host)]!;
  }
  return out;
}

function secretPathOf(auth: Connection["auth"]): string | null {
  switch (auth.kind) {
    case "oauth":
    case "client-credentials":
    case "github-app":
      return auth.accessTokenRef.path;
    case "header":
      return auth.valueRef.path;
    case "sigv4":
      return auth.accessKeyIdRef.path;
    case "none":
      return null;
  }
}
