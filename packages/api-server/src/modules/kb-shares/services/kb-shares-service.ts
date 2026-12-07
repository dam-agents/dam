import { TRPCError } from "@trpc/server";

import { legacyShareRoots } from "../domain/legacy-roots.js";
import type {
  Agent,
  AgentsService,
  KbShareCreateInput,
  KbShareRefreshInput,
  KbSharesService,
  KbShareStringResult,
  KbShareView,
} from "api-server-api";
import { securityLog } from "../../../core/security-log.js";
import {
  formatShareString,
  mintShareSecret,
  shareIdFromRowId,
} from "../domain/share-string.js";
import type { KbShareRow } from "../domain/types.js";

export const KB_SHARE_CREATION_PAUSED_MESSAGE =
  "knowledge base sharing is paused; no new shares can be created";

export interface KbSharesServiceDeps {
  owner: string;
  agents: Pick<AgentsService, "get">;
  findActiveByAgent: (agentId: string) => Promise<KbShareRow | null>;
  listActiveByOwner: (owner: string) => Promise<KbShareRow[]>;
  updateSecret: (agentId: string, secret: string) => Promise<boolean>;
  updateRoots: (agentId: string, roots: readonly string[]) => Promise<boolean>;
  revokeByAgent: (agentId: string) => Promise<KbShareRow | null>;
  purgeShareObjects: (row: KbShareRow) => Promise<void>;
  requestFlush: (agentId: string) => Promise<void>;
  unconfigurePod: (agentId: string) => Promise<void>;
  logActor?: "user" | "agent";
}

function rowToView(row: KbShareRow): KbShareView {
  return {
    agentId: row.agentId,
    publicName: row.publicName,
    roots: row.roots,
    publishState: row.publishState,
    publishError: row.publishError,
    snapshotCreatedAt: row.snapshotCreatedAt
      ? row.snapshotCreatedAt.toISOString()
      : null,
    documentCount: row.documentCount,
    totalSizeBytes: row.totalSizeBytes,
    queryCount: row.queryCount,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function createKbSharesService(
  deps: KbSharesServiceDeps,
): KbSharesService {
  function logShareAction(event: string, agentId: string): void {
    const asAgent = deps.logActor === "agent";
    securityLog("info", event, {
      category: "resource",
      actor: asAgent ? agentId : deps.owner,
      actorKind: asAgent ? "agent" : "user",
      ...(asAgent ? { surface: "mcp" as const } : {}),
      agentId,
      result: "success",
    });
  }

  function nudgePublish(agentId: string): void {
    void deps.requestFlush(agentId).catch((err: unknown) => {
      process.stderr.write(
        `[kb-shares] publish nudge failed for ${agentId}: ${err}\n`,
      );
    });
  }

  async function requireOwnedKnowledgeBase(agentId: string): Promise<Agent> {
    const agent = await deps.agents.get(agentId);
    if (!agent) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "knowledge base not found",
      });
    }
    if (rootsOf(agent).length === 0) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "sharing is available only for knowledge bases",
      });
    }
    return agent;
  }

  async function requireActiveShare(agentId: string): Promise<KbShareRow> {
    await requireOwnedKnowledgeBase(agentId);
    const row = await deps.findActiveByAgent(agentId);
    if (!row) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "this knowledge base is not shared",
      });
    }
    return row;
  }

  return {
    async status(agentId: string): Promise<KbShareView | null> {
      await requireOwnedKnowledgeBase(agentId);
      const row = await deps.findActiveByAgent(agentId);
      return row ? rowToView(row) : null;
    },

    async list(): Promise<KbShareView[]> {
      const rows = await deps.listActiveByOwner(deps.owner);
      return rows.map(rowToView);
    },

    async create(_input: KbShareCreateInput): Promise<KbShareView> {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: KB_SHARE_CREATION_PAUSED_MESSAGE,
      });
    },

    async reveal(agentId: string): Promise<KbShareStringResult> {
      const row = await requireActiveShare(agentId);
      return {
        shareString: formatShareString(shareIdFromRowId(row.id), row.secret),
      };
    },

    async rotate(agentId: string): Promise<KbShareStringResult> {
      const row = await requireActiveShare(agentId);
      const secret = mintShareSecret();
      await deps.updateSecret(agentId, secret);
      logShareAction("kb_share.rotated", agentId);
      return {
        shareString: formatShareString(shareIdFromRowId(row.id), secret),
      };
    },

    async revoke(agentId: string): Promise<void> {
      await requireActiveShare(agentId);
      const revoked = await deps.revokeByAgent(agentId);
      logShareAction("kb_share.revoked", agentId);
      void deps.unconfigurePod(agentId).catch(() => {});
      if (revoked) {
        void deps.purgeShareObjects(revoked).catch((err: unknown) => {
          process.stderr.write(
            `[kb-shares] snapshot purge failed for ${agentId}: ${err}\n`,
          );
        });
      }
    },

    async refresh(input: KbShareRefreshInput): Promise<KbShareView> {
      await requireActiveShare(input.agentId);
      if (input.roots) {
        await deps.updateRoots(input.agentId, input.roots);
      }
      nudgePublish(input.agentId);
      const row = await requireActiveShare(input.agentId);
      return rowToView(row);
    },
  };
}

function rootsOf(agent: {
  kind?: string;
  kbTemplateId?: string;
  kbShareRoots?: readonly string[];
}): readonly string[] {
  if (agent.kbShareRoots && agent.kbShareRoots.length > 0)
    return agent.kbShareRoots;
  if (agent.kind !== "knowledge-base") return [];
  return legacyShareRoots(agent.kbTemplateId);
}
