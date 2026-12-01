import type { ConnectionTemplateView } from "api-server-api";

const INTERNAL_ONLY_TEMPLATE_IDS: ReadonlySet<string> = new Set([
  "spotify",
  "youtube",
  "custom-client-credentials",
]);

const INTERNAL_ONLY_TEMPLATE_ID_PREFIXES: readonly string[] = ["google-"];

export function isInternalOnlyTemplate(id: string): boolean {
  return (
    INTERNAL_ONLY_TEMPLATE_IDS.has(id) ||
    INTERNAL_ONLY_TEMPLATE_ID_PREFIXES.some((prefix) => id.startsWith(prefix))
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: what the catalog offers: the internal-only templates only for a tester who turned the advanced-connections switch on. */
export function filterOfferedTemplates<
  T extends Pick<ConnectionTemplateView, "id">,
>(templates: readonly T[], showInternal: boolean): T[] {
  if (showInternal) return [...templates];
  return templates.filter((t) => !isInternalOnlyTemplate(t.id));
}
