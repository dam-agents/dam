import { z } from "zod";
import { displayLabel, resolveGitHubIdentity } from "./github-identity.js";
import { outboundFetch } from "./outbound-fetch.js";
import { RefusedTarget } from "./refused-target.js";

const LOOKUP_TIMEOUT_MS = 10_000;

export type AccountLookup = (accessToken: string) => Promise<string>;

const slackAuthTestSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  user: z.string().optional(),
  user_id: z.string().optional(),
  team: z.string().optional(),
});

const slackUserInfoSchema = z.object({
  ok: z.boolean(),
  user: z
    .object({
      real_name: z.string().optional(),
      profile: z
        .object({
          real_name: z.string().optional(),
          display_name: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

const googleUserInfoSchema = z.object({ email: z.string().min(1) });

const RECOGNIZED_SLACK_ERRORS = new Set([
  "invalid_auth",
  "not_authed",
  "account_inactive",
  "token_revoked",
  "token_expired",
  "missing_scope",
  "no_permission",
  "ratelimited",
]);

export async function getJson(
  url: string,
  accessToken: string,
  method: "GET" | "POST" = "GET",
  signal: AbortSignal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  operation = "account lookup",
): Promise<unknown> {
  let res: Response;
  try {
    res = await outboundFetch(url, {
      method,
      signal,
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch (err) {
    if (err instanceof RefusedTarget) throw err;
    throw new Error(
      err instanceof Error && err.name === "TimeoutError"
        ? `${operation} timed out`
        : `${operation} could not be reached`,
    );
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`${operation} failed: HTTP ${res.status}`);
  }
  const parsed = await res.json().catch(() => null);
  if (parsed === null) {
    throw new Error(`${operation} returned invalid JSON`);
  }
  return parsed;
}

async function slackPersonName(
  accessToken: string,
  userId: string,
): Promise<string | undefined> {
  const parsed = slackUserInfoSchema.safeParse(
    await getJson(
      `https://slack.com/api/users.info?user=${encodeURIComponent(userId)}`,
      accessToken,
      "GET",
      AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      "Slack users.info",
    ),
  );
  if (!parsed.success || !parsed.data.ok) return undefined;
  const info = parsed.data;
  return (
    info.user?.profile?.real_name ||
    info.user?.real_name ||
    info.user?.profile?.display_name ||
    undefined
  );
}

export const lookupSlackAccount: AccountLookup = async (accessToken) => {
  const parsed = slackAuthTestSchema.safeParse(
    await getJson(
      "https://slack.com/api/auth.test",
      accessToken,
      "POST",
      AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      "Slack auth.test",
    ),
  );
  if (!parsed.success) {
    throw new Error("Slack auth.test returned an invalid response");
  }
  const who = parsed.data;
  if (!who.ok || !who.user_id) {
    const code =
      who.error && RECOGNIZED_SLACK_ERRORS.has(who.error)
        ? who.error
        : who.ok
          ? "no user"
          : "refused";
    throw new Error(`Slack auth.test failed: ${code}`);
  }
  const person =
    (await slackPersonName(accessToken, who.user_id)) ??
    who.user ??
    who.user_id;
  const label = who.team ? `${person} (${who.team})` : person;
  return displayLabel(label);
};

export const lookupGitHubAccount: AccountLookup = async (accessToken) =>
  (await resolveGitHubIdentity(accessToken)).login;

export const lookupGoogleAccount: AccountLookup = async (accessToken) => {
  const parsed = googleUserInfoSchema.safeParse(
    await getJson(
      "https://openidconnect.googleapis.com/v1/userinfo",
      accessToken,
      "GET",
      AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      "Google userinfo",
    ),
  );
  if (!parsed.success) {
    throw new Error("Google userinfo returned an invalid response");
  }
  return displayLabel(parsed.data.email);
};
