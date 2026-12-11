import { z } from "zod";
import {
  senderSchema,
  sessionDefaultKind,
  sessionPurposeSchema,
  sessionSettingsSchema,
  type Sender,
} from "agent-runtime-api";
import {
  platformSenderEntrySchema,
  platformVerdictSchema,
  type PlatformSenderEntry,
  type PlatformVerdict,
} from "api-server-api";
import type { DocumentStoreBackend } from "../../../core/document-store.js";
import { validSessionRecordSchema } from "./session-map-store.js";

export const platformSessionMetaSchema = z.object({
  mode: z.string().optional(),
  type: z.string().optional(),
  scheduleId: z.string().optional(),
  initialization: z.boolean().optional(),
  purpose: sessionPurposeSchema.optional().catch(undefined),
  threadTs: z.string().optional(),
  ref: z.string().optional(),
  reportTo: z.string().optional(),
  reportToSession: z.string().optional(),
  reportName: z.string().optional(),
  fireEvent: z.string().optional(),
  harness: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  settings: sessionSettingsSchema.optional(),
  follows: sessionDefaultKind.nullable().optional(),
  followsAfter: z.number().int().nonnegative().optional(),
  title: z.string().optional(),
  customTitle: z.string().optional(),
});

const sessionMetaEntrySchema = z.object({
  meta: platformSessionMetaSchema.catch({}),
  createdAt: z.string(),
  lastActivityAt: z.string().optional(),
  seenAt: z.string().optional(),
  runStartedAt: z.string().optional(),
  runTotalMs: z.number().optional(),
  runCount: z.number().optional(),
  runStarts: z.array(z.string()).optional(),
  failed: z.boolean().optional().catch(undefined),
  unstored: z.boolean().optional(),
  senders: z.array(platformSenderEntrySchema).optional().catch(undefined),
  starter: senderSchema.optional().catch(undefined),
  verdicts: z.array(platformVerdictSchema).optional().catch(undefined),
  cutToolCalls: z.array(z.string()).optional().catch(undefined),
  continuedScheduleIds: z.array(z.string()).optional().catch(undefined),
});

const RUN_STARTS_CAP = 500;
const SENDERS_CAP = 500;
const VERDICTS_CAP = 500;
const CUT_TOOL_CALLS_CAP = 500;
const CONTINUED_SCHEDULES_CAP = 500;

const sessionMetadataStateSchema = z.object({
  sessions: validSessionRecordSchema(sessionMetaEntrySchema),
  tombstones: z.array(z.string()).default([]),
});

export type PlatformSessionMeta = z.infer<typeof platformSessionMetaSchema>;
export type SessionMetaEntry = z.infer<typeof sessionMetaEntrySchema>;

export interface SessionMetadataStore {
  get(sessionId: string): SessionMetaEntry | undefined;
  findByRef(ref: string): string | undefined;
  set(sessionId: string, meta: PlatformSessionMeta): void;
  recordActivity(sessionId: string): void;
  recordSeen(sessionId: string): void;
  startRun(sessionId: string): string | null;
  finishRun(sessionId: string): void;
  markFailed(sessionId: string): void;
  clearFailed(sessionId: string): void;
  runStartsOf(sessionId: string): string[];
  recordSender(sessionId: string, entry: PlatformSenderEntry): void;
  sendersOf(sessionId: string): PlatformSenderEntry[];
  recordVerdict(sessionId: string, verdict: PlatformVerdict): void;
  verdictsOf(sessionId: string): PlatformVerdict[];
  recordCutToolCalls(sessionId: string, toolCallIds: string[]): void;
  cutToolCallsOf(sessionId: string): string[];
  recordContinuation(sessionId: string, scheduleId: string): void;
  copyAttribution(
    sessionId: string,
    fromSessionId: string,
    opts: { starter: boolean },
  ): void;
  markUnstored(sessionId: string): void;
  markStored(sessionId: string): void;
  clearFireEvent(sessionId: string): void;
  all(): Record<string, SessionMetaEntry>;
  adopt(
    sessionId: string,
    fromSessionId: string,
    meta: PlatformSessionMeta,
  ): void;
  tombstone(sessionId: string): void;
  isTombstoned(sessionId: string): boolean;
  settleTerminalSessions(
    conversationOf: (
      harness: string,
      sessionId: string,
    ) => TerminalConversation,
  ): TerminalSettlement;
}

export type TerminalConversation =
  { kind: "same-id" } | { kind: "harness-id"; id: string } | { kind: "none" };

export interface TerminalSettlement {
  moved: { from: string; to: string }[];
  kept: string[];
  retired: string[];
}

const earliest = (a: string, b: string): string => (a < b ? a : b);

const latest = (
  a: string | undefined,
  b: string | undefined,
): string | undefined =>
  a === undefined ? b : b === undefined || a > b ? a : b;

export function createSessionMetadataStore(
  backend: DocumentStoreBackend,
  now: () => string = () => new Date().toISOString(),
): SessionMetadataStore {
  const store = backend.open("session-metadata", {
    schema: sessionMetadataStateSchema,
    initial: () => ({ sessions: {}, tombstones: [] }),
  });

  {
    const { sessions, tombstones } = store.read();
    const stale = Object.values(sessions).some(
      (e) => e.seenAt === undefined || e.runStartedAt !== undefined,
    );
    if (stale) {
      const fixed: Record<string, SessionMetaEntry> = {};
      for (const [id, e] of Object.entries(sessions)) {
        const { runStartedAt: _abandoned, ...rest } = e;
        fixed[id] = {
          ...rest,
          seenAt: e.seenAt ?? e.lastActivityAt ?? e.createdAt,
        };
      }
      store.write({ sessions: fixed, tombstones });
    }
  }

  function update(
    sessionId: string,
    fn: (
      existing: SessionMetaEntry,
      sessions: Record<string, SessionMetaEntry>,
    ) => SessionMetaEntry | null,
  ): void {
    const { sessions, tombstones } = store.read();
    const existing = sessions[sessionId];
    if (!existing) return;
    const next = fn(existing, sessions);
    if (!next) return;
    store.write({ tombstones, sessions: { ...sessions, [sessionId]: next } });
  }

  return {
    get(sessionId) {
      return store.read().sessions[sessionId];
    },
    findByRef(ref) {
      const { sessions, tombstones } = store.read();
      const dead = new Set(tombstones);
      for (const [sessionId, entry] of Object.entries(sessions)) {
        if (entry.meta.ref === ref && !dead.has(sessionId)) return sessionId;
      }
      return undefined;
    },
    set(sessionId, meta) {
      const { sessions, tombstones } = store.read();
      const existing = sessions[sessionId];
      const lease = existing?.meta;
      store.write({
        tombstones,
        sessions: {
          ...sessions,
          [sessionId]: {
            ...existing,
            meta: {
              ...(lease?.harness !== undefined && { harness: lease.harness }),
              ...(lease?.provider !== undefined && {
                provider: lease.provider,
              }),
              ...(lease?.model !== undefined && { model: lease.model }),
              ...meta,
            },
            createdAt: existing?.createdAt ?? now(),
            seenAt: existing?.seenAt ?? now(),
          },
        },
      });
    },
    adopt(sessionId, fromSessionId, meta) {
      const { sessions, tombstones } = store.read();
      const from = sessions[fromSessionId];
      store.write({
        tombstones,
        sessions: {
          ...sessions,
          [sessionId]: {
            meta,
            createdAt: from?.createdAt ?? now(),
            seenAt: now(),
            lastActivityAt: now(),
            ...(from?.continuedScheduleIds !== undefined && {
              continuedScheduleIds: from.continuedScheduleIds,
            }),
          },
        },
      });
    },
    recordActivity(sessionId) {
      update(sessionId, (e) => ({ ...e, lastActivityAt: now() }));
    },
    recordSeen(sessionId) {
      update(sessionId, (e) => ({ ...e, seenAt: now() }));
    },
    startRun(sessionId) {
      let stamp: string | null = null;
      update(sessionId, (e) => {
        if (e.runStartedAt) return null;
        stamp = now();
        return {
          ...e,
          runStartedAt: stamp,
          runStarts: [...(e.runStarts ?? []), stamp].slice(-RUN_STARTS_CAP),
        };
      });
      return stamp;
    },
    finishRun(sessionId) {
      update(sessionId, (e) => {
        if (!e.runStartedAt) return null;
        const { runStartedAt, ...rest } = e;
        const measured = Date.parse(now()) - Date.parse(runStartedAt);
        const elapsed = Number.isFinite(measured) ? measured : 0;
        return {
          ...rest,
          runTotalMs: (e.runTotalMs ?? 0) + Math.max(0, elapsed),
          runCount: (e.runCount ?? 0) + 1,
        };
      });
    },
    markFailed(sessionId) {
      update(sessionId, (e) => (e.failed ? null : { ...e, failed: true }));
    },
    clearFailed(sessionId) {
      update(sessionId, (e) => {
        if (e.failed === undefined) return null;
        const { failed: _cleared, ...rest } = e;
        return rest;
      });
    },
    runStartsOf(sessionId) {
      return [...(store.read().sessions[sessionId]?.runStarts ?? [])];
    },
    recordContinuation(sessionId, scheduleId) {
      update(sessionId, (e) =>
        e.continuedScheduleIds?.includes(scheduleId)
          ? null
          : {
              ...e,
              continuedScheduleIds: [
                ...(e.continuedScheduleIds ?? []),
                scheduleId,
              ].slice(-CONTINUED_SCHEDULES_CAP),
            },
      );
    },
    recordSender(sessionId, entry) {
      update(sessionId, (e) => ({
        ...e,
        senders: [...(e.senders ?? []), entry].slice(-SENDERS_CAP),
        starter: e.starter ?? entry.sender,
      }));
    },
    sendersOf(sessionId) {
      return [...(store.read().sessions[sessionId]?.senders ?? [])];
    },
    recordVerdict(sessionId, verdict) {
      update(sessionId, (e) => ({
        ...e,
        verdicts: [
          ...(e.verdicts ?? []).filter(
            (v) => v.toolCallId !== verdict.toolCallId,
          ),
          verdict,
        ].slice(-VERDICTS_CAP),
      }));
    },
    verdictsOf(sessionId) {
      return [...(store.read().sessions[sessionId]?.verdicts ?? [])];
    },
    recordCutToolCalls(sessionId, toolCallIds) {
      if (toolCallIds.length === 0) return;
      update(sessionId, (e) => ({
        ...e,
        cutToolCalls: [
          ...(e.cutToolCalls ?? []).filter((id) => !toolCallIds.includes(id)),
          ...toolCallIds,
        ].slice(-CUT_TOOL_CALLS_CAP),
      }));
    },
    cutToolCallsOf(sessionId) {
      return [...(store.read().sessions[sessionId]?.cutToolCalls ?? [])];
    },
    copyAttribution(sessionId, fromSessionId, opts) {
      update(sessionId, (e, sessions) => {
        const from = sessions[fromSessionId];
        if (!from) return null;
        const starter: Sender | undefined = opts.starter
          ? from.starter
          : e.starter;
        return {
          ...e,
          ...(from.senders !== undefined && { senders: from.senders }),
          ...(from.verdicts !== undefined && { verdicts: from.verdicts }),
          ...(from.cutToolCalls !== undefined && {
            cutToolCalls: from.cutToolCalls,
          }),
          ...(starter !== undefined && { starter }),
        };
      });
    },
    markUnstored(sessionId) {
      update(sessionId, (e) => (e.unstored ? null : { ...e, unstored: true }));
    },
    clearFireEvent(sessionId) {
      update(sessionId, (e) => {
        if (e.meta.fireEvent === undefined) return null;
        const { fireEvent: _fired, ...meta } = e.meta;
        return { ...e, meta };
      });
    },
    markStored(sessionId) {
      update(sessionId, (e) => {
        if (!e.unstored) return null;
        const { unstored: _stored, ...rest } = e;
        return rest;
      });
    },
    all() {
      return store.read().sessions;
    },
    tombstone(sessionId) {
      const { sessions, tombstones } = store.read();
      if (tombstones.includes(sessionId)) return;
      const next = { ...sessions };
      delete next[sessionId];
      store.write({ sessions: next, tombstones: [...tombstones, sessionId] });
    },
    isTombstoned(sessionId) {
      return store.read().tombstones.includes(sessionId);
    },
    settleTerminalSessions(conversationOf) {
      const { sessions, tombstones } = store.read();
      const next = { ...sessions };
      const dead = [...tombstones];
      const settled: TerminalSettlement = { moved: [], kept: [], retired: [] };
      for (const [sessionId, entry] of Object.entries(sessions)) {
        if (entry.meta.mode !== "terminal") continue;
        const harness = entry.meta.harness;
        const conversation: TerminalConversation =
          harness === undefined
            ? { kind: "none" }
            : conversationOf(harness, sessionId);
        if (conversation.kind === "none") {
          delete next[sessionId];
          if (!dead.includes(sessionId)) dead.push(sessionId);
          settled.retired.push(sessionId);
          continue;
        }
        const chat = { ...entry, meta: { ...entry.meta, mode: "chat" } };
        const target =
          conversation.kind === "harness-id" ? conversation.id : sessionId;
        if (target === sessionId) {
          next[sessionId] = chat;
          settled.kept.push(sessionId);
          continue;
        }
        const opened = next[target];
        delete next[sessionId];
        next[target] = opened
          ? {
              ...chat,
              createdAt: earliest(opened.createdAt, chat.createdAt),
              ...optionalStamps(opened, chat),
            }
          : chat;
        settled.moved.push({ from: sessionId, to: target });
      }
      const changed =
        settled.moved.length + settled.kept.length + settled.retired.length;
      if (changed > 0) store.write({ sessions: next, tombstones: dead });
      return settled;
    },
  };
}

function optionalStamps(
  a: SessionMetaEntry,
  b: SessionMetaEntry,
): Pick<SessionMetaEntry, "lastActivityAt" | "seenAt"> {
  const lastActivityAt = latest(a.lastActivityAt, b.lastActivityAt);
  const seenAt = latest(a.seenAt, b.seenAt);
  return {
    ...(lastActivityAt !== undefined && { lastActivityAt }),
    ...(seenAt !== undefined && { seenAt }),
  };
}
