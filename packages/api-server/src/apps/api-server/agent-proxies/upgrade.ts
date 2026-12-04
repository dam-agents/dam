import type { WebSocket, WebSocketServer } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { URLPattern } from "node:url";
import type { AgentPermission, UserIdentity } from "api-server-api";
import { getLogger } from "../../../core/logger.js";
import { securityLog } from "../../../core/security-log.js";
import type { IsAcceptedPort } from "../../../modules/terms/index.js";
import {
  clientSurface,
  hasAgentBinding,
  actorOf,
  logWsAttach,
  upgradeSourceIp,
  type Authenticate,
  type AuthDenialKind,
  type SurfaceAttribution,
  type WsAuthSite,
} from "../admission/auth.js";
import { holdsScope } from "api-server-api";
import { watchApiKey } from "../admission/api-key-watch.js";
import { emit, EventType } from "../../../events.js";
import type { EditorSockets } from "./editor-sockets.js";

export type RelayDenialKind = "not-owner" | "not-permitted" | "terms-stale";

export type RelayAdmissionDenialKind = AuthDenialKind | RelayDenialKind;

const upgradeDenial: Record<RelayAdmissionDenialKind, string> = {
  "missing-token": "401 Unauthorized",
  unauthorized: "401 Unauthorized",
  forbidden: "403 Forbidden",
  "agent-key": "403 Forbidden",
  "auth-unavailable": "503 Service Unavailable",
  "terms-stale": "412 Precondition Failed",
  "not-owner": "404 Not Found",
  "not-permitted": "403 Forbidden",
};

export interface RelayEditor {
  email: string;
  ownerSub: string;
  permissions: AgentPermission[];
}

export type RelayStanding =
  { role: "owner" } | ({ role: "editor" } & RelayEditor);

export type RelayAdmissionResult =
  | {
      ok: true;
      user: UserIdentity;
      surface: string;
      editor: RelayEditor | null;
      stillAllowed: () => Promise<boolean>;
      attached: () => void;
      opened: (client: WebSocket) => void;
      watchKey: (onDead: () => void) => () => void;
    }
  | { ok: false; kind: RelayAdmissionDenialKind };

export interface RelayAdmissionDeps {
  authenticate: Authenticate;
  standingOf: (
    agentId: string,
    user: UserIdentity,
  ) => Promise<RelayStanding | null>;
  editorSockets: EditorSockets;
  isTermsAccepted: IsAcceptedPort;
  surfaceAttribution: SurfaceAttribution;
  ownerMayAct?: (sub: string) => Promise<boolean>;
}

export type RelayAdmission = (
  req: IncomingMessage,
  url: URL,
  agentId: string,
  relay: { kind: string; permission: AgentPermission },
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

export function createRelayAdmission(deps: RelayAdmissionDeps): RelayAdmission {
  return async (req, url, agentId, { kind: relayKind, permission }) => {
    const connectedAt = performance.now();
    const site: WsAuthSite = {
      edge: "ws",
      relay: relayKind,
      agentId,
      sourceIp: upgradeSourceIp(req),
    };

    const token = upgradeToken(req, url);
    const admitted = await deps.authenticate(token, site);
    if (!admitted.ok) return admitted;
    const { user } = admitted.principal;

    const standing = await deps.standingOf(agentId, user);
    if (standing === null) {
      securityLog("warn", "ws.owner_mismatch", {
        category: "authz",
        ...actorOf(user),
        surface: "ws",
        agentId,
        decision: "deny",
        reason: "not-owner",
        sourceIp: site.sourceIp,
        detail: { relay: relayKind },
      });
      return { ok: false, kind: "not-owner" };
    }
    const editor = standing.role === "editor" ? standing : null;
    if (editor) {
      const allowed = editor.permissions.includes(permission);
      securityLog(allowed ? "info" : "warn", "agent.editor_act", {
        category: "authz",
        actor: user.sub,
        actorKind: "user",
        surface: "ws",
        agentId,
        result: allowed ? "success" : "failure",
        decision: allowed ? "allow" : "deny",
        sourceIp: site.sourceIp,
        detail: { ownerSub: editor.ownerSub, permission, relay: relayKind },
      });
      if (!allowed) return { ok: false, kind: "not-permitted" };
    }
    if (
      !holdsScope(
        user,
        permission === "terminal" ? "terminal:manage" : "sessions:manage",
      ) ||
      !hasAgentBinding(user, agentId)
    ) {
      return { ok: false, kind: "not-permitted" };
    }

    if (!(await deps.isTermsAccepted(user.sub))) {
      securityLog("warn", "ws.terms_block", {
        category: "authz",
        actor: user.sub,
        actorKind: "user",
        surface: "ws",
        agentId,
        decision: "deny",
        reason: "terms-not-accepted",
        sourceIp: site.sourceIp,
        detail: { relay: relayKind },
      });
      return { ok: false, kind: "terms-stale" };
    }

    const surface = clientSurface(admitted.principal, deps.surfaceAttribution);
    if (url.searchParams.get("passive") !== "1") {
      emit({
        type: EventType.AgentRelayAttached,
        agentId,
        actorSub: user.sub,
        surface,
        relay: relayKind,
      });
    }
    return {
      ok: true,
      user,
      surface,
      stillAllowed: async () => {
        try {
          if (deps.ownerMayAct && !(await deps.ownerMayAct(user.sub)))
            return false;
          const again = await deps.standingOf(agentId, user);
          if (again === null) return false;
          return editor
            ? again.role === "editor" && again.permissions.includes(permission)
            : again.role === "owner";
        } catch {
          return true;
        }
      },
      editor: editor && {
        email: editor.email,
        ownerSub: editor.ownerSub,
        permissions: editor.permissions,
      },
      opened: (client) => {
        if (editor)
          deps.editorSockets.track(
            agentId,
            { sub: user.sub, email: editor.email },
            client,
          );
      },
      attached: () =>
        logWsAttach(user, site, Math.round(performance.now() - connectedAt)),
      watchKey: (onDead) =>
        user.keyId === undefined
          ? () => {}
          : watchApiKey(deps.authenticate, token, site, onDead),
    };
  };
}

interface UpgradeTarget {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
}
export interface RelayActor {
  sub: string;
  email: string | null;
  surface: string;
  editor: RelayEditor | null;
  attached: () => void;
  opened: (client: WebSocket) => void;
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
  permission: AgentPermission,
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
    const standing = setInterval(() => {
      if (socket.destroyed) return;
      void admitted.stillAllowed().then((allowed) => {
        if (!allowed) socket.destroy();
      });
    }, STANDING_RECHECK_MS);
    socket.once("close", () => clearInterval(standing));
    socket.once(
      "close",
      admitted.watchKey(() => socket.destroy()),
    );
    relay.handleUpgrade(req, socket, head, agentId, {
      sub: admitted.user.sub,
      email: admitted.user.email ?? null,
      surface: admitted.surface,
      editor: admitted.editor,
      attached: admitted.attached,
      opened: admitted.opened,
    });
  };
}
