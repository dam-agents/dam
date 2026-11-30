import type { Contribution } from "api-server-api";
import type { ConnectionTemplate } from "./connection-template.js";

type Injection = Extract<Contribution, { kind: "egress-inject" }>;

/* UNIT_BOUNDARY_DESCRIPTION: what the api-server last saw of a Template's injections: the hosts it injected on, and every host it injected on before and no longer does. A Connection keeps the injections it was made with, so this record is how a later start tells a host the Template dropped, which its Connections lose, from a host a Connection has from its own settings, which it keeps. */
export interface TemplateHostsRecord {
  hosts: string[];
  droppedHosts: string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the injections a Template gives every Connection made from it. One whose host names a placeholder, such as `{host}`, takes the host from the Connection's own settings, so it is not the Template's to sync. */
function templateInjections(template: ConnectionTemplate): Injection[] {
  return template.contributions.filter(
    (c): c is Injection => c.kind === "egress-inject" && !c.host.includes("{"),
  );
}

export function templateInjectionHosts(template: ConnectionTemplate): string[] {
  return [...new Set(templateInjections(template).map((c) => c.host))].sort();
}

/* UNIT_BOUNDARY_DESCRIPTION: the record after this start. A Template seen for the first time drops nothing, since nothing says which hosts it had before. A host it had last time, or dropped before, and does not have now is dropped; a host it has again is no longer. */
export function nextTemplateHostsRecord(
  previous: TemplateHostsRecord | null,
  hosts: readonly string[],
): TemplateHostsRecord {
  const now = new Set(hosts);
  const dropped = previous
    ? [...new Set([...previous.droppedHosts, ...previous.hosts])]
        .filter((h) => !now.has(h))
        .sort()
    : [];
  return { hosts: [...now].sort(), droppedHosts: dropped };
}

export function sameTemplateHostsRecord(
  a: TemplateHostsRecord,
  b: TemplateHostsRecord,
): boolean {
  const same = (x: readonly string[], y: readonly string[]) =>
    x.length === y.length && x.every((v, i) => v === y[i]);
  return same(a.hosts, b.hosts) && same(a.droppedHosts, b.droppedHosts);
}

export interface SyncedInjections {
  contributions: Contribution[];
  added: string[];
  removed: string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the contributions a Connection should have for the hosts its Template injects on today: every injection on a host the Template dropped is taken out, and every injection of the Template on a host the Connection has none on is added, after what it has. Every other contribution, the injections of the Connection's own settings among them, stays as it is. Null when nothing changes. */
export function syncedInjections(
  contributions: readonly Contribution[],
  template: ConnectionTemplate,
  droppedHosts: readonly string[],
): SyncedInjections | null {
  const injections = templateInjections(template);
  const templateHosts = new Set(injections.map((c) => c.host));
  const dropped = new Set(droppedHosts.filter((h) => !templateHosts.has(h)));
  const isDropped = (c: Contribution) =>
    c.kind === "egress-inject" && dropped.has(c.host);
  const kept = contributions.filter((c) => !isDropped(c));
  const have = new Set(
    kept.flatMap((c) => (c.kind === "egress-inject" ? [c.host] : [])),
  );
  const add = injections.filter((c) => !have.has(c.host));
  const removed = [
    ...new Set(
      contributions.flatMap((c) =>
        c.kind === "egress-inject" && isDropped(c) ? [c.host] : [],
      ),
    ),
  ];
  if (add.length === 0 && removed.length === 0) return null;
  return {
    contributions: [...kept, ...add],
    added: [...new Set(add.map((c) => c.host))],
    removed,
  };
}
