import { z } from "zod";
import { boundedSet } from "../../../core/bounded-map.js";

export interface KeycloakUserDirectory {
  resolveByEmail(email: string): Promise<string | null>;
  resolveBySub(sub: string): Promise<string | null>;
  resolveVerifiedEmailBySub(sub: string): Promise<string | null>;
  resolveDisplayNameBySub(sub: string): Promise<string | null>;
  resolveManyBySub(subs: string[]): Promise<Map<string, string>>;
  searchSubs(text: string, max: number): Promise<Set<string>>;
  isActive(sub: string): Promise<boolean>;
  hasRealmRole(sub: string, role: string): Promise<boolean>;
}

export interface KeycloakUserDirectoryConfig {
  keycloakUrl: string;
  keycloakRealm: string;
  clientId: string;
  clientSecret: string;
  requiredRole?: string;
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

export interface DirectoryUser {
  email: string | null;
  displayName: string | null;
}

interface CachedUser {
  user: DirectoryUser | null;
  expiresAt: number;
}

interface CachedLookup {
  email: string | null;
  expiresAt: number;
}

export interface KeycloakUserRecord {
  email?: string;
  firstName?: string;
  lastName?: string;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Keycloak keeps the given and family name in
 * separate fields and either can be missing, so the display name is whatever
 * parts exist joined by a space. A record with neither has no display name at
 * all — callers must render nothing rather than fall back to the email, which
 * is a real mailbox and would leak on the unauthenticated Public Agent Page.
 */
export function toDirectoryUser(record: KeycloakUserRecord): DirectoryUser {
  const parts = [record.firstName, record.lastName]
    .map((part) => part?.trim())
    .filter((part): part is string => !!part);
  return {
    email: record.email ?? null,
    displayName: parts.length > 0 ? parts.join(" ") : null,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the three facts a pairing needs from a Keycloak
 * user record. Anything else the admin API sends is ignored; any of these
 * missing or mistyped makes the record unknown, which the lookup treats as no
 * mailbox at all. */
const verifiedEmailRecordSchema = z.object({
  enabled: z.boolean(),
  emailVerified: z.boolean(),
  email: z.string(),
});

const TOKEN_MARGIN_SECONDS = 30;
const LOOKUP_TTL_MS = 60_000;
const USER_LOOKUP_TIMEOUT_MS = 3_000;

export function createKeycloakUserDirectory(
  config: KeycloakUserDirectoryConfig,
): KeycloakUserDirectory {
  let tokenCache: CachedToken | null = null;
  const subCache = new Map<string, CachedUser>();
  const emailToSubCache = new Map<string, CachedLookup>();
  const realmRoleCache = new Map<string, { has: boolean; expiresAt: number }>();

  async function getAdminToken(signal?: AbortSignal): Promise<string> {
    const now = Date.now() / 1000;
    if (tokenCache && tokenCache.expiresAt > now + TOKEN_MARGIN_SECONDS) {
      return tokenCache.accessToken;
    }
    const params = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: config.clientId,
      client_secret: config.clientSecret,
    });
    let res: Response;
    try {
      res = await fetch(
        `${config.keycloakUrl}/realms/${config.keycloakRealm}/protocol/openid-connect/token`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: params,
          redirect: "error",
          signal,
        },
      );
    } catch (err) {
      throw new Error(
        err instanceof Error && err.name === "TimeoutError"
          ? "Keycloak admin token request timed out"
          : "Keycloak admin token request failed",
      );
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`Keycloak admin token request failed: ${res.status}`);
    }
    const data = (await res.json().catch(() => null)) as {
      access_token?: unknown;
      expires_in?: unknown;
    } | null;
    if (!data || typeof data.access_token !== "string") {
      throw new Error("Keycloak admin token response was not usable");
    }
    const expiresIn =
      typeof data.expires_in === "number" ? data.expires_in : 60;
    const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;
    tokenCache = { accessToken: data.access_token, expiresAt };
    return data.access_token;
  }

  async function adminFetch(
    path: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    const token = await getAdminToken(signal);
    try {
      return await fetch(
        `${config.keycloakUrl}/admin/realms/${config.keycloakRealm}${path}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal,
        },
      );
    } catch (err) {
      throw new Error(
        err instanceof Error && err.name === "TimeoutError"
          ? "Keycloak admin request timed out"
          : "Keycloak admin request failed",
      );
    }
  }

  async function fetchUser(sub: string): Promise<DirectoryUser | null> {
    const now = Date.now();
    const cached = subCache.get(sub);
    if (cached && cached.expiresAt > now) return cached.user;

    try {
      const res = await adminFetch(
        `/users/${encodeURIComponent(sub)}`,
        AbortSignal.timeout(USER_LOOKUP_TIMEOUT_MS),
      );
      if (!res.ok) {
        process.stderr.write(
          `[keycloak-user-directory] user lookup ${sub} failed: ${res.status}\n`,
        );
        boundedSet(subCache, sub, {
          user: null,
          expiresAt: now + LOOKUP_TTL_MS,
        });
        return null;
      }
      const raw = (await res.json().catch(() => null)) as unknown;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        process.stderr.write(
          `[keycloak-user-directory] user lookup ${sub} was not usable\n`,
        );
        return null;
      }
      const user = toDirectoryUser(raw as KeycloakUserRecord);
      boundedSet(subCache, sub, { user, expiresAt: now + LOOKUP_TTL_MS });
      return user;
    } catch {
      process.stderr.write(
        `[keycloak-user-directory] user lookup ${sub} errored\n`,
      );
      return null;
    }
  }

  return {
    async resolveByEmail(email) {
      const now = Date.now();
      const cached = emailToSubCache.get(email);
      if (cached && cached.expiresAt > now) return cached.email;

      const query = new URLSearchParams({ email, exact: "true" });
      const res = await adminFetch(`/users?${query}`);
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`Keycloak user lookup by email failed: ${res.status}`);
      }
      const users = (await res.json().catch(() => null)) as Array<
        { id: string } & KeycloakUserRecord
      > | null;
      if (!Array.isArray(users)) {
        throw new Error("Keycloak user lookup by email was not usable");
      }
      const sub =
        users.find((u) => u.email?.toLowerCase() === email.toLowerCase())?.id ??
        null;
      boundedSet(emailToSubCache, email, {
        email: sub,
        expiresAt: now + LOOKUP_TTL_MS,
      });
      if (sub) {
        const lookedUp = users.find((u) => u.id === sub);
        if (lookedUp) {
          boundedSet(subCache, sub, {
            user: toDirectoryUser(lookedUp),
            expiresAt: now + LOOKUP_TTL_MS,
          });
        }
      }
      return sub;
    },

    async resolveBySub(sub) {
      return (await fetchUser(sub))?.email ?? null;
    },

    /* UNIT_BOUNDARY_DESCRIPTION: pairing a Slack account to an owner rests on
     * this mailbox, so it answers only a mailbox Keycloak itself calls verified
     * on a user it calls enabled, and nothing at all when it cannot tell — the
     * cached DirectoryUser drops both flags, so this reads the record. A field
     * that is missing or of another shape is unknown, never false. */
    async resolveVerifiedEmailBySub(sub) {
      try {
        const res = await adminFetch(
          `/users/${encodeURIComponent(sub)}`,
          AbortSignal.timeout(USER_LOOKUP_TIMEOUT_MS),
        );
        if (!res.ok) return null;
        const parsed = verifiedEmailRecordSchema.safeParse(
          await res.json().catch(() => null),
        );
        if (!parsed.success) {
          process.stderr.write(
            `[keycloak-user-directory] verified email lookup ${sub} was not usable\n`,
          );
          return null;
        }
        const { enabled, emailVerified, email } = parsed.data;
        if (enabled !== true || emailVerified !== true) return null;
        return email.trim().length > 0 ? email : null;
      } catch {
        process.stderr.write(
          `[keycloak-user-directory] verified email lookup ${sub} errored\n`,
        );
        return null;
      }
    },

    async resolveDisplayNameBySub(sub) {
      return (await fetchUser(sub))?.displayName ?? null;
    },

    async isActive(sub) {
      const res = await adminFetch(`/users/${encodeURIComponent(sub)}`);
      if (res.status === 404) return false;
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`Keycloak user lookup by sub failed: ${res.status}`);
      }
      const user = (await res.json().catch(() => null)) as {
        enabled?: boolean;
      } | null;
      if (!user || typeof user !== "object" || Array.isArray(user)) {
        throw new Error("Keycloak user lookup by sub was not usable");
      }
      if (user.enabled === false) return false;
      const requiredRole = config.requiredRole;
      if (!requiredRole) return true;
      const roles = await adminFetch(
        `/users/${encodeURIComponent(sub)}/role-mappings/realm/composite`,
      );
      if (!roles.ok) {
        await roles.body?.cancel();
        throw new Error(`Keycloak role lookup by sub failed: ${roles.status}`);
      }
      const held = z
        .array(z.object({ name: z.string() }))
        .safeParse(await roles.json().catch(() => null));
      if (!held.success) {
        throw new Error("Keycloak role lookup by sub was not usable");
      }
      return held.data.some((role) => role.name === requiredRole);
    },

    async hasRealmRole(sub, role) {
      const key = `${sub}\u0000${role}`;
      const now = Date.now();
      const cached = realmRoleCache.get(key);
      if (cached && cached.expiresAt > now) return cached.has;
      try {
        const res = await adminFetch(
          `/users/${encodeURIComponent(sub)}/role-mappings/realm/composite`,
          AbortSignal.timeout(USER_LOOKUP_TIMEOUT_MS),
        );
        if (!res.ok) {
          process.stderr.write(
            `[keycloak-user-directory] realm roles of ${sub} failed: ${res.status}\n`,
          );
          return false;
        }
        const roles = (await res.json()) as Array<{ name?: string }>;
        const has = roles.some((r) => r.name === role);
        boundedSet(realmRoleCache, key, {
          has,
          expiresAt: now + LOOKUP_TTL_MS,
        });
        return has;
      } catch (err) {
        process.stderr.write(
          `[keycloak-user-directory] realm roles of ${sub} errored: ${err}\n`,
        );
        return false;
      }
    },

    async searchSubs(text, max) {
      const query = new URLSearchParams({
        search: `*${text}*`,
        briefRepresentation: "true",
        max: String(max),
      });
      const res = await adminFetch(`/users?${query}`);
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`Keycloak user search failed: ${res.status}`);
      }
      const users = (await res.json().catch(() => null)) as Array<{
        id: string;
      }> | null;
      if (!Array.isArray(users)) {
        throw new Error("Keycloak user search was not usable");
      }
      return new Set(users.map((u) => u.id));
    },

    async resolveManyBySub(subs) {
      const result = new Map<string, string>();
      await Promise.all(
        subs.map(async (sub) => {
          const email = (await fetchUser(sub))?.email;
          if (email) result.set(sub, email);
        }),
      );
      return result;
    },
  };
}
