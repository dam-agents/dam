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

/* UNIT_BOUNDARY_DESCRIPTION: what the catalog offers: never a template the install turned off, and the internal-only templates only for a tester who turned the advanced-connections switch on. */
export function filterOfferedTemplates<
  T extends Pick<ConnectionTemplateView, "id" | "disabledReason">,
>(templates: readonly T[], showInternal: boolean): T[] {
  return templates.filter(
    (t) =>
      t.disabledReason === undefined &&
      (showInternal || !isInternalOnlyTemplate(t.id)),
  );
}
