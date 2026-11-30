import { formatError } from "../../../core/format-error.js";
import { getLogger } from "../../../core/logger.js";
import type { XactLock } from "../../../core/xact-lock.js";
import type { ConnectionTemplateRegistry } from "../domain/connection-template.js";
import {
  nextTemplateHostsRecord,
  sameTemplateHostsRecord,
  templateInjectionHosts,
  type TemplateHostsRecord,
} from "../domain/template-hosts.js";
import type { TemplateHostsRepository } from "../infrastructure/template-hosts-repository.js";
import type { TemplateHostsSync } from "../services/connections-service.js";

export const TEMPLATE_HOSTS_SYNC_LOCK_KEY = "connections:template-hosts-sync";

export interface TemplateHostsSyncDeps {
  templates: ConnectionTemplateRegistry;
  records: TemplateHostsRepository;
  ownersOfTemplates: (templateIds: string[]) => Promise<string[]>;
  syncFor: (owner: string) => TemplateHostsSync;
  lock: XactLock;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the hosts a Template injects on change only with
 * a release or the install's settings, and both start the api-server again, so
 * at every start each Connection is brought to the hosts its Template injects
 * on today, with no script and no reconnect. The record of what each Template
 * injected on last time says which hosts it dropped since; a Template's record
 * is written only when it changed. The whole sync holds one lock, so replicas
 * that start together do it once: the others wait, then find nothing to
 * change. Every Connection is compared at every start, and one that is already
 * right is not written, so a Connection an older replica made during a rollout
 * is brought along at the next start. An owner whose sync fails does not stop
 * the others.
 */
export async function syncTemplateHosts(
  deps: TemplateHostsSyncDeps,
): Promise<void> {
  await deps.lock(TEMPLATE_HOSTS_SYNC_LOCK_KEY, async () => {
    const previous = await deps.records.list();
    const next = new Map<string, TemplateHostsRecord>();
    for (const template of deps.templates.list()) {
      next.set(
        template.id,
        nextTemplateHostsRecord(
          previous.get(template.id) ?? null,
          templateInjectionHosts(template),
        ),
      );
    }
    const relevant = [...next].filter(
      ([, r]) => r.hosts.length > 0 || r.droppedHosts.length > 0,
    );
    const dropped = new Map(
      relevant
        .filter(([, r]) => r.droppedHosts.length > 0)
        .map(([id, r]) => [id, r.droppedHosts] as const),
    );
    const owners = await deps.ownersOfTemplates(relevant.map(([id]) => id));
    for (const owner of [...new Set(owners)].sort()) {
      try {
        await deps.syncFor(owner).syncTemplateHosts(dropped);
      } catch (err) {
        getLogger().error(
          { owner, reason: formatError(err) },
          "connections.template_hosts_sync_failed",
        );
      }
    }
    for (const [id, record] of next) {
      const before = previous.get(id);
      if (before && sameTemplateHostsRecord(before, record)) continue;
      await deps.records.put(id, record);
    }
  });
}
