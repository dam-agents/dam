import type { EnvironmentView } from "api-server-api";

/** UNIT_BOUNDARY_DESCRIPTION: the name of the query parameter the App gate sends a person back with: the page of a Restricted Agent's App to show in that Agent's browser panel. */
export const OPEN_APP_PARAM = "open-app";

/* UNIT_BOUNDARY_DESCRIPTION: the address to show in an Agent's browser panel for a link an Agent wrote, or null when the link names no endpoint of the Apps given. Only a web address passes, and it is written anew from its origin, path, query and fragment, so a name and password before the host never reach the panel. */
export function ownAppAddress(
  link: string,
  apps: readonly Pick<EnvironmentView, "endpoints">[],
): string | null {
  if (!URL.canParse(link)) return null;
  const asked = new URL(link);
  if (asked.protocol !== "http:" && asked.protocol !== "https:") return null;
  const own = apps.some((app) =>
    app.endpoints.some(
      (endpoint) =>
        endpoint.url !== null &&
        URL.canParse(endpoint.url) &&
        new URL(endpoint.url).origin === asked.origin,
    ),
  );
  return own
    ? `${asked.origin}${asked.pathname}${asked.search}${asked.hash}`
    : null;
}
