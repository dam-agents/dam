import { z } from "zod";

import { authFetch } from "../../../auth.js";

const installStatusSchema = z.object({ canInstall: z.boolean() });
const installLinkSchema = z.object({ url: z.url() });

export async function fetchSlackInstallAvailability(): Promise<boolean> {
  const res = await authFetch("/api/slack/install/status");
  const routeIsNotMounted = res.status === 404;
  if (routeIsNotMounted) return false;
  if (!res.ok) {
    throw new Error(`Couldn't check the Slack install surface (${res.status})`);
  }
  return installStatusSchema.parse(await res.json()).canInstall;
}

export async function fetchSlackInstallLink(): Promise<string> {
  const res = await authFetch("/api/slack/install/start");
  if (!res.ok) {
    throw new Error(`Couldn't start the install (${res.status})`);
  }
  return installLinkSchema.parse(await res.json()).url;
}
