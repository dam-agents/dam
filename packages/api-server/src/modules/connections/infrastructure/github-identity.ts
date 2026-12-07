import { z } from "zod";
import { outboundFetch } from "./outbound-fetch.js";
import { RefusedTarget } from "./refused-target.js";

const USER_LOOKUP_TIMEOUT_MS = 10_000;

export interface GitHubIdentity {
  login: string;
  name: string;
  email: string;
}

const userSchema = z.object({
  login: z.string(),
  id: z.number(),
  name: z.string().nullable(),
  email: z.string().nullable(),
});

export function stripControlChars(name: string): string {
  return [...name]
    .filter((c) => {
      const code = c.codePointAt(0) ?? 0;
      return code >= 0x20 && !(code >= 0x7f && code <= 0x9f);
    })
    .join("");
}

export function displayLabel(label: string): string {
  const kept = [...stripControlChars(label)].filter((c) => {
    const code = c.codePointAt(0) ?? 0;
    return code < 0xd800 || code > 0xdfff;
  });
  return kept.slice(0, 200).join("");
}

export async function resolveGitHubIdentity(
  accessToken: string,
): Promise<GitHubIdentity> {
  let res: Response;
  try {
    res = await outboundFetch("https://api.github.com/user", {
      signal: AbortSignal.timeout(USER_LOOKUP_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "platform",
      },
    });
  } catch (err) {
    if (err instanceof RefusedTarget) throw err;
    throw new Error(
      err instanceof Error && err.name === "TimeoutError"
        ? "GitHub GET /user timed out"
        : "GitHub GET /user could not be reached",
    );
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`GitHub GET /user failed: ${res.status}`);
  }
  const parsed = userSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) {
    throw new Error("GitHub GET /user returned an invalid response");
  }
  const user = parsed.data;
  return {
    login: stripControlChars(user.login),
    name: stripControlChars(user.name ?? user.login),
    email: user.email ?? `${user.id}+${user.login}@users.noreply.github.com`,
  };
}
