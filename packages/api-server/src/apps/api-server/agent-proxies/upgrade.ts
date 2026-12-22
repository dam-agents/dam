import type { WebSocketServer } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { URLPattern } from "node:url";
import {
  accountableUser,
  accountWideAgents,
  signedInEmailOf,
  type Authenticated,
  type Permission,
  type RequestAccess,
} from "api-server-api";
import { TRPCError } from "@trpc/server";
import { getLogger } from "../../../core/logger.js";
import { securityLog } from "../../../core/security-log.js";
import type { IsAcceptedPort } from "../../../modules/terms/index.js";
import {
  clientSurface,
  actorOf,
  logWsAttach,
  upgradeSourceIp,
  type Authenticate,
  type AuthDenialKind,
  type SurfaceAttribution,
  type WsAuthSite,
} from "../admission/auth.js";
import { watchApiKey } from "../admission/api-key-watch.js";
import { emit, EventType } from "../../../events.js";
import type { Decide, PermissionsOn } from "../access/enforcement.js";
import type { AccessChanges } from "./access-changes.js";
import {
  RUNTIME_PERMISSIONS,
  runtimePermissionOf,
} from "../access/runtime-calls.js";

export type RelayDenialKind = "not-owner" | "not-permitted" | "terms-stale";

export type RelayAdmissionDenialKind = AuthDenialKind | RelayDenialKind;

const upgradeDenial: Record<RelayAdmissionDenialKind, string> = {
  "missing-token": "401 Unauthorized",
  unauthorized: "401 Unauthorized",
  forbidden: "403 Forbidden",
  "auth-unavailable": "503 Service Unavailable",
  "terms-stale": "412 Precondition Failed",
  "not-owner": "404 Not Found",
  "not-permitted": "403 Forbidden",
};

export type RelayAdmissionResult =
  | {
      ok: true;
      caller: Authenticated;
      surface: string;
      mayCall: (path: string) => boolean;
      marksSeen: boolean;
      stillAllowed: () => Promise<boolean>;
      attached: () => void;
      watchKey: (onDead: () => void) => () => void;
      watchAccess: (onChange: () => void) => () => void;
    }
  | { ok: false; kind: RelayAdmissionDenialKind };

export interface RelayAdmissionDeps {
  authenticate: Authenticate;
  decide: Decide;
  permissionsOn: PermissionsOn;
  accessChanges: AccessChanges;
  isTermsAccepted: IsAcceptedPort;
  surfaceAttribution: SurfaceAttribution;
  ownerMayAct?: (sub: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: set on a relay whose page must not hold its caller's credential: the socket then names a ticket, and this reads who it was given to, for this Agent. With it set, no other credential opens the relay. */
  ticket?: (
    token: string | null,
    agentId: string,
  ) => Promise<{ caller: Authenticated; surface: string } | null>;
}

export type RelayAdmission = (
  req: IncomingMessage,
  url: URL,
  agentId: string,
  relay: { kind: string; permission: Permission },
) => Promise<RelayAdmissionResult>;

const BEARER = "Bearer ";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the credential a relay upgrade carries. A browser
 * cannot set a header on a WebSocket, so it sends the credential as the
 * `token` query parameter. The CLI sends it in `Authorization: Bearer` too,
 * and the header wins: inside an Agent the CLI holds only a placeholder, and
 * the Agent's gateway puts the real key in that header, never in the query.
 */
export function upgradeToken(req: IncomingMessage, url: URL): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith(BEARER)) return header.slice(BEARER.length);
  return url.searchParams.get("token");
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Admits a socket to one Agent's runtime through
 * the one enforcement point, as an API call on that Agent is admitted: the
 * relay's permission must be allowed there, then the user who answers for
 * the caller must have accepted the current terms. The socket keeps what its
 * caller holds of the runtime's own procedures, so each call it carries is
 * screened. It is decided again every minute while it stays open, and at
 * once when who may reach the Agent changes, what it holds taken afresh. A
 * decision that fails closes it like a refusal, and so does one through
 * another role, which the client opens again under that role.
 */
export function createRelayAdmission(deps: RelayAdmissionDeps): RelayAdmission {
  /* UNIT_BOUNDARY_DESCRIPTION: who opens the socket and from which client: the credential's own answer, or on a relay opened by ticket, the person the ticket was given to. A ticket that opens nothing is refused like a credential that proves nobody. */
  const prove = async (
    token: string | null,
    site: WsAuthSite,
    agentId: string,
  ): Promise<
    | { ok: true; caller: Authenticated; surface: string }
    | { ok: false; kind: AuthDenialKind }
  > => {
    if (deps.ticket) {
      if (token === null) return { ok: false, kind: "missing-token" };
      const held = await deps.ticket(token, agentId);
      return held === null
        ? { ok: false, kind: "unauthorized" }
        : { ok: true, ...held };
    }
    const admitted = await deps.authenticate(token, site);
    if (!admitted.ok) return admitted;
    return {
      ok: true,
      caller: admitted.principal.caller,
      surface: clientSurface(admitted.principal, deps.surfaceAttribution),
    };
  };
  return async (req, url, agentId, { kind: relayKind, permission }) => {
    const connectedAt = performance.now();
    const site: WsAuthSite = {
      edge: "ws",
      relay: relayKind,
      agentId,
      sourceIp: upgradeSourceIp(req),
    };

    const token = upgradeToken(req, url);
    const proven = await prove(token, site, agentId);
    if (!proven.ok) return proven;
    const { caller } = proven;
    const target = {
      on: "agent" as const,
      agent: { kind: "agent" as const, agentId },
    };
    const call = { path: `relay.${relayKind}`, type: "subscription" as const };
    const decided = async (): Promise<
      RequestAccess | RelayAdmissionDenialKind
    > => {
      try {
        return await deps.decide(caller, permission, target, call);
      } catch (err) {
        if (!(err instanceof TRPCError)) throw err;
        return err.code === "NOT_FOUND" ? "not-owner" : "not-permitted";
      }
    };
    const access = await decided();
    if (typeof access === "string") return { ok: false, kind: access };

    const answering = accountableUser(caller.principal);
    if (!(await deps.isTermsAccepted(answering))) {
      securityLog("warn", "ws.terms_block", {
        category: "authz",
        ...actorOf(caller),
        surface: "ws",
        agentId,
        decision: "deny",
        reason: "terms-not-accepted",
        sourceIp: site.sourceIp,
        detail: { relay: relayKind },
      });
      return { ok: false, kind: "terms-stale" };
    }

    let held = await deps.permissionsOn(caller, agentId, RUNTIME_PERMISSIONS);
    const { surface } = proven;
    if (url.searchParams.get("passive") !== "1") {
      emit({
        type: EventType.AgentRelayAttached,
        agentId,
        actorSub: caller.principal.id,
        surface,
        relay: relayKind,
      });
    }
    return {
      ok: true,
      caller,
      surface,
      mayCall: (path) => {
        const needs = runtimePermissionOf(path);
        return needs !== null && held.has(needs);
      },
      marksSeen: viewsAsOwner(access),
      stillAllowed: async () => {
        try {
          if (deps.ownerMayAct && !(await deps.ownerMayAct(answering)))
            return false;
          const now = await decided();
          if (typeof now === "string") return false;
          if (viewsAsOwner(now) !== viewsAsOwner(access)) return false;
          held = await deps.permissionsOn(caller, agentId, RUNTIME_PERMISSIONS);
          return true;
        } catch (err) {
          getLogger().warn({ err, agentId }, "relay.recheck_failed");
          return false;
        }
      },
      attached: () =>
        logWsAttach(caller, site, Math.round(performance.now() - connectedAt)),
      watchKey: (onDead) =>
        caller.credential.kind === "session" || deps.ticket
          ? () => {}
          : watchApiKey(deps.authenticate, token, site, onDead),
      watchAccess: (onChange) => deps.accessChanges.watch(agentId, onChange),
    };
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether what a socket shows marks the owner's sessions seen. Read state is the owner's, so only a socket that acts through the owner's role, the one role that reaches the whole account, marks it; an editor's or an Agent's view leaves a session unread for the owner. */
function viewsAsOwner(access: RequestAccess): boolean {
  return accountWideAgents(access) === "*";
}

interface UpgradeTarget {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
}
/* UNIT_BOUNDARY_DESCRIPTION: who a relay carries a socket for: the principal's id, a person's verified email when one signed in, the client surface, which of the runtime's own procedures the caller may call, and whether what it shows marks the owner's sessions seen. */
export interface RelayActor {
  sub: string;
  email: string | null;
  surface: string;
  mayCall: (path: string) => boolean;
  marksSeen: boolean;
  attached: () => void;
}

interface RelayTarget {
  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    agentId: string,
    actor: RelayActor,
  ): void;
}

export type UpgradeRouteHandler = (
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  url: URL,
  params: Record<string, string | undefined>,
) => void | Promise<void>;

const HSTS = "Strict-Transport-Security: max-age=31536000; includeSubDomains";

const STANDING_RECHECK_MS = 60_000;

export function addUpgradeSecurityHeaders(wss: WebSocketServer): void {
  wss.on("headers", (headers) => {
    headers.push(HSTS);
  });
}

export function createUpgradeHandler(
  routes: Record<string, UpgradeRouteHandler>,
) {
  const table = Object.entries(routes).map(([pathname, handler]) => ({
    pattern: new URLPattern({ pathname }),
    handler,
  }));

  return async (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> => {
    let path = "";
    try {
      const url = new URL(req.url!, `http://${req.headers.host}`);
      path = url.pathname;
      for (const { pattern, handler } of table) {
        const match = pattern.exec(url.href);
        if (!match) continue;
        await handler(req, socket, head, url, match.pathname.groups);
        return;
      }
    } catch (err) {
      getLogger().error(
        { path, error: (err as Error).message },
        "upgrade.route.failed",
      );
    }
    socket.destroy();
  };
}

export const selfAuthenticated =
  (target: UpgradeTarget): UpgradeRouteHandler =>
  (req, socket, head) => {
    target.handleUpgrade(req, socket, head);
  };

export function relayRoute(
  admission: RelayAdmission,
  relay: RelayTarget,
  relayKind: string,
  permission: Permission,
  agentAllows?: (agentId: string) => Promise<boolean>,
): UpgradeRouteHandler {
  return async (req, socket, head, url, params) => {
    if (params.id === undefined) {
      throw new Error(`relayRoute(${relayKind}): pattern captured no :id`);
    }
    const agentId = decodeURIComponent(params.id);

    const deny = (kind: RelayAdmissionDenialKind) => {
      socket.write(`HTTP/1.1 ${upgradeDenial[kind]}\r\n${HSTS}\r\n\r\n`);
      socket.destroy();
    };
    const admitted = await admission(req, url, agentId, {
      kind: relayKind,
      permission,
    });
    if (!admitted.ok) return deny(admitted.kind);
    if (agentAllows && !(await agentAllows(agentId)))
      return deny("not-permitted");
    if (socket.destroyed) return;
    const decideAgain = () => {
      if (socket.destroyed) return;
      void admitted.stillAllowed().then((allowed) => {
        if (!allowed) socket.destroy();
      });
    };
    const standing = setInterval(decideAgain, STANDING_RECHECK_MS);
    socket.once("close", () => clearInterval(standing));
    socket.once("close", admitted.watchAccess(decideAgain));
    socket.once(
      "close",
      admitted.watchKey(() => socket.destroy()),
    );
    relay.handleUpgrade(req, socket, head, agentId, {
      sub: admitted.caller.principal.id,
      email: signedInEmailOf(admitted.caller),
      surface: admitted.surface,
      mayCall: admitted.mayCall,
      marksSeen: admitted.marksSeen,
      attached: admitted.attached,
    });
  };
}
