import { senderSchema } from "agent-runtime-api";
import { z } from "zod";

export const PROMPT_QUEUE_FULL_CODE = "PROMPT_QUEUE_FULL";

export const PROMPT_QUEUE_FULL_MESSAGE = "prompt queue full";

export const AUTH_ERROR_HINT_LINK_TEXT = "Settings › Providers";

export const AUTH_ERROR_HINT = `The provider rejected the key this agent uses — it may be wrong, revoked or expired. In ${AUTH_ERROR_HINT_LINK_TEXT}, replace the key or recheck it with Recheck keys if shown, then send the message again.`;

export const PROMPT_NOT_QUEUED_CODE = "PROMPT_NOT_QUEUED";

export const PROMPT_NOT_QUEUED_MESSAGE = "prompt is no longer queued";

export const REWRITE_REFUSED_CODE = "REWRITE_REFUSED";

export const REWRITE_BUSY_CODE = "REWRITE_BUSY";

export type JsonRpcId = string | number;

export interface JsonRpcRequest<P = unknown> {
  jsonrpc?: string;
  id: JsonRpcId;
  method: string;
  params?: P;
}

export interface JsonRpcResponse {
  jsonrpc?: string;
  id: JsonRpcId;
  result?: unknown;
  error?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc?: string;
  method: string;
  params?: unknown;
}

export type JsonRpcFrame =
  JsonRpcRequest | JsonRpcResponse | JsonRpcNotification;

export function isNonNullObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export function paramsOf(frame: unknown): Record<string, unknown> | null {
  if (!isNonNullObject(frame)) return null;
  return isNonNullObject(frame.params) ? frame.params : null;
}

export function resultOf(frame: unknown): Record<string, unknown> | null {
  if (!isNonNullObject(frame)) return null;
  return isNonNullObject(frame.result) ? frame.result : null;
}

export function sessionUpdateOf(
  frame: unknown,
): Record<string, unknown> | null {
  if (!isNonNullObject(frame) || frame.method !== "session/update") return null;
  const params = paramsOf(frame);
  return params !== null && isNonNullObject(params.update)
    ? params.update
    : null;
}

export function stringAt(value: unknown, key: string): string | null {
  const found = isNonNullObject(value) ? value[key] : undefined;
  return typeof found === "string" ? found : null;
}

export function parseFrame(line: string): JsonRpcFrame | null {
  try {
    const f = JSON.parse(line);
    return f && typeof f === "object" ? (f as JsonRpcFrame) : null;
  } catch {
    return null;
  }
}

export function isRequest<P = unknown>(msg: unknown): msg is JsonRpcRequest<P> {
  if (!isNonNullObject(msg)) return false;
  const m = msg as Partial<JsonRpcRequest>;
  return m.id !== undefined && typeof m.method === "string";
}

export function isResponse(msg: unknown): msg is JsonRpcResponse {
  if (!isNonNullObject(msg)) return false;
  const m = msg as Partial<JsonRpcResponse> & Partial<JsonRpcRequest>;
  if (m.id === undefined) return false;
  if (m.method !== undefined) return false;
  return m.result !== undefined || m.error !== undefined;
}

export const STEER_METHOD = "_session/steering";

export const steerResponseSchema = z.object({
  outcome: z.string().optional(),
  reason: z.string().optional(),
});

export const steerRequestParamsSchema = z.object({
  sessionId: z.string().min(1),
  prompt: z.array(z.unknown()).min(1),
  _meta: z.object({
    platform: z.object({
      promptId: z.string().min(1),
      targetPromptId: z.string().min(1),
      channelRules: z.string().min(1).optional(),
    }),
  }),
});

export const sessionSteeringSchema = z.enum(["native", "interrupt"]);
export type SessionSteering = z.infer<typeof sessionSteeringSchema>;

export function steeringSupported(initializeResult: unknown): boolean {
  const parsed = z
    .object({
      _meta: z.object({
        steering: z.object({ supported: z.literal(true) }),
      }),
    })
    .safeParse(initializeResult);
  return parsed.success;
}

export function jsonRpcErrorDetails(data: unknown): string | undefined {
  if (typeof data === "string" && data) return data;
  if (data && typeof data === "object") {
    const details = (data as { details?: unknown }).details;
    if (typeof details === "string" && details) return details;
  }
  return undefined;
}

const platformTurnErrorSchema = z.object({
  message: z.string().min(1),
  details: z.string().min(1).optional(),
});

export const platformTurnEndedParamsSchema = z.object({
  sessionId: z.string().min(1),
  promptId: z.string().min(1).optional(),
  turnId: z.string().min(1).optional(),
  stopReason: z.string().min(1).optional(),
  error: platformTurnErrorSchema.optional(),
  model: z.string().min(1).optional(),
  chatFormFix: z.number().int().min(1).optional(),
});
export type PlatformTurnEndedParams = z.infer<
  typeof platformTurnEndedParamsSchema
>;

const platformTurnEndedNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("platform/turnEnded"),
  params: platformTurnEndedParamsSchema,
});
type PlatformTurnEndedNotification = z.infer<
  typeof platformTurnEndedNotificationSchema
>;

export function buildPlatformTurnEndedNotification(
  params: PlatformTurnEndedParams,
): PlatformTurnEndedNotification {
  return platformTurnEndedNotificationSchema.parse({
    jsonrpc: "2.0",
    method: "platform/turnEnded",
    params,
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: where a logged line sits in its Session's Replay Log: the file's epoch and the line's byte position in it, one numbering for the runtime's memory and the file. A client keeps the address of the last whole line it holds and loads again with it as `since`, to get only what follows. A streaming reply's chunks carry none until the reply is one line. */
export const platformLineAddressSchema = z.object({
  epoch: z.string().min(1),
  position: z.number().int().nonnegative(),
});
export type PlatformLineAddress = z.infer<typeof platformLineAddressSchema>;

export const platformCatchUpMetaSchema = z.object({
  address: platformLineAddressSchema.optional(),
  epochChanged: z.boolean().optional(),
  gap: z.boolean().optional(),
});
export type PlatformCatchUpMeta = z.infer<typeof platformCatchUpMetaSchema>;

export const platformFrameMetaSchema = z.object({
  at: z.string().datetime({ offset: true }).optional(),
  address: platformLineAddressSchema.optional(),
  ownEcho: z.boolean().optional(),
  replayFor: z.string().min(1).optional(),
  telemetryPromptId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  stopReason: z.string().min(1).optional(),
});

export const platformClippedReplayMetaSchema = z.object({
  older: z.string().min(1).optional(),
});

export const platformReplayTurnMetaSchema = z.object({
  inFlight: z.boolean(),
  startedAt: z.string().datetime({ offset: true }).optional(),
  sender: senderSchema.optional(),
  interruptedAt: z.string().optional(),
  interruptedByStop: z.boolean().optional(),
});
export type PlatformReplayTurnMeta = z.infer<
  typeof platformReplayTurnMetaSchema
>;

export const promptBlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("image"),
    data: z.string(),
    mimeType: z.string(),
  }),
  z.object({
    type: z.literal("resource_link"),
    uri: z.string(),
    name: z.string(),
    mimeType: z.string().optional(),
    size: z.number().optional(),
  }),
]);
export type PromptBlock = z.infer<typeof promptBlockSchema>;

const UNDELIVERED_INLINE_IMAGE_BYTES_CAP = 4 * 1024 * 1024;

export function capInlineImages(blocks: PromptBlock[]): {
  blocks: PromptBlock[];
  droppedAttachments: string[];
} {
  const kept: PromptBlock[] = [];
  const droppedAttachments: string[] = [];
  let inlineBytes = 0;
  let images = 0;
  for (const block of blocks) {
    if (block.type !== "image") {
      kept.push(block);
      continue;
    }
    images += 1;
    if (inlineBytes + block.data.length > UNDELIVERED_INLINE_IMAGE_BYTES_CAP) {
      droppedAttachments.push(`pasted image ${String(images)}`);
      continue;
    }
    inlineBytes += block.data.length;
    kept.push(block);
  }
  return { blocks: kept, droppedAttachments };
}

export const platformUndeliveredPromptSchema = z.object({
  id: z.string().min(1),
  recordedAt: z.string(),
  blocks: z.array(promptBlockSchema).default([]),
  droppedAttachments: z.array(z.string()).default([]),
  reason: z.string().optional(),
});
export const platformUndeliveredMetaSchema = z.array(
  platformUndeliveredPromptSchema,
);

const PROMPT_AGE_MAX_MS = 365 * 24 * 60 * 60 * 1000;
/* UNIT_BOUNDARY_DESCRIPTION: how long ago a client first sent a prompt it sends again (`_meta.platform.firstSentMsAgo` of a `session/prompt`), measured on the client's own clock. The runtime queues the prompt ahead of those sent after it. */
export const platformPromptAgeSchema = z
  .number()
  .int()
  .nonnegative()
  .max(PROMPT_AGE_MAX_MS);

export const platformSupersededMetaSchema = z.array(z.string());

const CONTINUED_FROM_TEXT_MAX = 1024 * 1024;
const CONTINUED_FROM_LABEL_MAX = 200;
// UNIT_BOUNDARY_DESCRIPTION: a stored shape, read only: the copy of a finished Invocation's prompt and result that a chat continuing it started from, as an Agent's home may still hold it from before Invocations were removed. Nothing sends or writes one.
export const platformContinuedFromSchema = z.object({
  invocationId: z.string().min(1),
  label: z.string().min(1).max(CONTINUED_FROM_LABEL_MAX),
  prompt: z.string().max(CONTINUED_FROM_TEXT_MAX),
  result: z.string().max(CONTINUED_FROM_TEXT_MAX),
});
export type PlatformContinuedFrom = z.infer<typeof platformContinuedFromSchema>;
export type PlatformUndeliveredPrompt = z.infer<
  typeof platformUndeliveredPromptSchema
>;

export const platformPromptAcceptedParamsSchema = z.object({
  sessionId: z.string().min(1),
  promptId: z.string().min(1),
  queued: z.boolean(),
  steered: z.literal(true).optional(),
});
export type PlatformPromptAcceptedParams = z.infer<
  typeof platformPromptAcceptedParamsSchema
>;

const platformPromptAcceptedNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("platform/promptAccepted"),
  params: platformPromptAcceptedParamsSchema,
});
type PlatformPromptAcceptedNotification = z.infer<
  typeof platformPromptAcceptedNotificationSchema
>;

export function buildPlatformPromptAcceptedNotification(
  params: PlatformPromptAcceptedParams,
): PlatformPromptAcceptedNotification {
  return platformPromptAcceptedNotificationSchema.parse({
    jsonrpc: "2.0",
    method: "platform/promptAccepted",
    params,
  });
}

export const platformRunResultSchema = z.object({
  promptId: z.string().nullable(),
  stopReason: z.string().nullable(),
  finalText: z.string(),
  truncated: z.boolean(),
  endedAt: z.string(),
});
export type PlatformRunResult = z.infer<typeof platformRunResultSchema>;

export const platformRunResultResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("done"), result: platformRunResultSchema }),
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("interrupted") }),
  z.object({ status: z.literal("none") }),
]);

export const RUN_ENDED_CAPABILITY = "runEnded";

export const SERVES_STEERING_CAPABILITY = "servesSteering";

export function servesSteeringSupported(initializeResult: unknown): boolean {
  const parsed = z
    .object({
      _meta: z.object({
        platform: z.object({
          [SERVES_STEERING_CAPABILITY]: z.literal(true),
        }),
      }),
    })
    .safeParse(initializeResult);
  return parsed.success;
}

export function runEndedSupported(initializeResult: unknown): boolean {
  const parsed = z
    .object({
      _meta: z.object({
        platform: z.object({ [RUN_ENDED_CAPABILITY]: z.literal(true) }),
      }),
    })
    .safeParse(initializeResult);
  return parsed.success;
}

export const platformRunEndedParamsSchema = z.object({
  sessionId: z.string().min(1),
  promptId: z.string().min(1).optional(),
  stopReason: z.string().min(1).optional(),
});
export type PlatformRunEndedParams = z.infer<
  typeof platformRunEndedParamsSchema
>;

const platformRunEndedNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("platform/runEnded"),
  params: platformRunEndedParamsSchema,
});
type PlatformRunEndedNotification = z.infer<
  typeof platformRunEndedNotificationSchema
>;

export function buildPlatformRunEndedNotification(
  params: PlatformRunEndedParams,
): PlatformRunEndedNotification {
  return platformRunEndedNotificationSchema.parse({
    jsonrpc: "2.0",
    method: "platform/runEnded",
    params,
  });
}

export const platformRunStartsMetaSchema = z.array(
  z.string().datetime({ offset: true }),
);

export const platformRunStartedParamsSchema = z.object({
  sessionId: z.string().min(1),
  at: z.string().datetime({ offset: true }),
});
export type PlatformRunStartedParams = z.infer<
  typeof platformRunStartedParamsSchema
>;

const platformRunStartedNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("platform/runStarted"),
  params: platformRunStartedParamsSchema,
});
type PlatformRunStartedNotification = z.infer<
  typeof platformRunStartedNotificationSchema
>;

export function buildPlatformRunStartedNotification(
  params: PlatformRunStartedParams,
): PlatformRunStartedNotification {
  return platformRunStartedNotificationSchema.parse({
    jsonrpc: "2.0",
    method: "platform/runStarted",
    params,
  });
}

export const platformSenderEntrySchema = z.object({
  at: z.string().datetime({ offset: true }),
  promptId: z.string().min(1).optional(),
  sender: senderSchema,
});
export type PlatformSenderEntry = z.infer<typeof platformSenderEntrySchema>;

export const platformSendersMetaSchema = z.array(platformSenderEntrySchema);

export const platformSenderRecordedParamsSchema = z.object({
  sessionId: z.string(),
  entry: platformSenderEntrySchema,
});
export type PlatformSenderRecordedParams = z.infer<
  typeof platformSenderRecordedParamsSchema
>;

const platformSenderRecordedNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("platform/senderRecorded"),
  params: platformSenderRecordedParamsSchema,
});
type PlatformSenderRecordedNotification = z.infer<
  typeof platformSenderRecordedNotificationSchema
>;

export function buildPlatformSenderRecordedNotification(
  params: PlatformSenderRecordedParams,
): PlatformSenderRecordedNotification {
  return platformSenderRecordedNotificationSchema.parse({
    jsonrpc: "2.0",
    method: "platform/senderRecorded",
    params,
  });
}

export const platformTurnStartedParamsSchema = z.object({
  sessionId: z.string(),
  sender: senderSchema.optional(),
  promptId: z.string().optional(),
  turnId: z.string().optional(),
});
export type PlatformTurnStartedParams = z.infer<
  typeof platformTurnStartedParamsSchema
>;

const platformTurnStartedNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("platform/turnStarted"),
  params: platformTurnStartedParamsSchema,
});
type PlatformTurnStartedNotification = z.infer<
  typeof platformTurnStartedNotificationSchema
>;

export function buildPlatformTurnStartedNotification(
  params: PlatformTurnStartedParams,
): PlatformTurnStartedNotification {
  return platformTurnStartedNotificationSchema.parse({
    jsonrpc: "2.0",
    method: "platform/turnStarted",
    params,
  });
}

export const platformVerdictKindSchema = z.enum([
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
]);
export type PlatformVerdictKind = z.infer<typeof platformVerdictKindSchema>;

export const platformVerdictSchema = z.object({
  toolCallId: z.string().min(1),
  kind: platformVerdictKindSchema,
  by: senderSchema,
});
export type PlatformVerdict = z.infer<typeof platformVerdictSchema>;

export const platformVerdictsMetaSchema = z.array(platformVerdictSchema);

export const platformVerdictRecordedParamsSchema = z.object({
  sessionId: z.string(),
  verdict: platformVerdictSchema,
});
export type PlatformVerdictRecordedParams = z.infer<
  typeof platformVerdictRecordedParamsSchema
>;

const platformVerdictRecordedNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("platform/verdictRecorded"),
  params: platformVerdictRecordedParamsSchema,
});
type PlatformVerdictRecordedNotification = z.infer<
  typeof platformVerdictRecordedNotificationSchema
>;

export function buildPlatformVerdictRecordedNotification(
  params: PlatformVerdictRecordedParams,
): PlatformVerdictRecordedNotification {
  return platformVerdictRecordedNotificationSchema.parse({
    jsonrpc: "2.0",
    method: "platform/verdictRecorded",
    params,
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: where the api-server's relay writes the person
 * signed in on the socket: the Sender of a prompt, a queue edit, a rewrite or
 * a settings change in `params._meta.platform.sender`, and who answered a permission request in
 * `result._meta.platform.answeredBy`. The relay replaces what a client wrote
 * there, so the runtime trusts only these two places.
 */
export function stampedSenderOf(
  holder: unknown,
  key: "sender" | "answeredBy",
): z.infer<typeof senderSchema> | null {
  if (!isNonNullObject(holder)) return null;
  const meta = holder._meta;
  if (!isNonNullObject(meta) || !isNonNullObject(meta.platform)) return null;
  const parsed = senderSchema.safeParse(meta.platform[key]);
  return parsed.success ? parsed.data : null;
}

export const platformPromptStartedParamsSchema = z.object({
  sessionId: z.string().min(1),
  promptId: z.string().min(1),
});
export type PlatformPromptStartedParams = z.infer<
  typeof platformPromptStartedParamsSchema
>;

const platformPromptStartedNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("platform/promptStarted"),
  params: platformPromptStartedParamsSchema,
});
type PlatformPromptStartedNotification = z.infer<
  typeof platformPromptStartedNotificationSchema
>;

export function buildPlatformPromptStartedNotification(
  params: PlatformPromptStartedParams,
): PlatformPromptStartedNotification {
  return platformPromptStartedNotificationSchema.parse({
    jsonrpc: "2.0",
    method: "platform/promptStarted",
    params,
  });
}

export const queuedPromptSchema = z.object({
  promptId: z.string().nullable(),
  blocks: z.array(promptBlockSchema),
  queuedAt: z.string(),
  editable: z.boolean(),
  starting: z.boolean().optional(),
  steering: z.boolean().optional(),
  sender: senderSchema.optional(),
});
export type QueuedPrompt = z.infer<typeof queuedPromptSchema>;

export const platformQueueMetaSchema = z.array(queuedPromptSchema);

/* UNIT_BOUNDARY_DESCRIPTION: a prompt's queue record in the Session's Replay Log. The controller writes one when it accepts a prompt, with the prompt itself, and one more for each later change of a waiting prompt; a prompt's state is its last record, and its started or steered user message, written where it entered the conversation, ends the wait. After a restart the queue is rebuilt from these records. */
export const platformQueueRecordStateSchema = z.enum([
  "queued",
  "edited",
  "removed",
  "undelivered",
]);
export type PlatformQueueRecordState = z.infer<
  typeof platformQueueRecordStateSchema
>;

export const platformQueueRecordParamsSchema = z.object({
  sessionId: z.string().min(1),
  promptId: z.string().min(1),
  state: platformQueueRecordStateSchema,
  at: z.string(),
  prompt: z.array(z.unknown()).optional(),
  editable: z.boolean().optional(),
  steerable: z.boolean().optional(),
  unattended: z.boolean().optional(),
  sender: senderSchema.optional(),
  channelRules: z.string().min(1).optional(),
  sentAt: z.string().optional(),
});
export type PlatformQueueRecordParams = z.infer<
  typeof platformQueueRecordParamsSchema
>;

const platformQueueRecordNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("platform/queueRecord"),
  params: platformQueueRecordParamsSchema,
});
type PlatformQueueRecordNotification = z.infer<
  typeof platformQueueRecordNotificationSchema
>;

export function buildPlatformQueueRecordNotification(
  params: PlatformQueueRecordParams,
): PlatformQueueRecordNotification {
  return platformQueueRecordNotificationSchema.parse({
    jsonrpc: "2.0",
    method: "platform/queueRecord",
    params,
  });
}

export const platformQueueChangedParamsSchema = z.object({
  sessionId: z.string().min(1),
  items: platformQueueMetaSchema,
});
export type PlatformQueueChangedParams = z.infer<
  typeof platformQueueChangedParamsSchema
>;

const platformQueueChangedNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("platform/queueChanged"),
  params: platformQueueChangedParamsSchema,
});
type PlatformQueueChangedNotification = z.infer<
  typeof platformQueueChangedNotificationSchema
>;

export function buildPlatformQueueChangedNotification(
  params: PlatformQueueChangedParams,
): PlatformQueueChangedNotification {
  return platformQueueChangedNotificationSchema.parse({
    jsonrpc: "2.0",
    method: "platform/queueChanged",
    params,
  });
}

export const platformSessionResetParamsSchema = z.object({
  sessionId: z.string().min(1),
});
export type PlatformSessionResetParams = z.infer<
  typeof platformSessionResetParamsSchema
>;

const platformSessionResetNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("platform/sessionReset"),
  params: platformSessionResetParamsSchema,
});
type PlatformSessionResetNotification = z.infer<
  typeof platformSessionResetNotificationSchema
>;

export function buildPlatformSessionResetNotification(
  params: PlatformSessionResetParams,
): PlatformSessionResetNotification {
  return platformSessionResetNotificationSchema.parse({
    jsonrpc: "2.0",
    method: "platform/sessionReset",
    params,
  });
}

export const platformUpdateQueuedParamsSchema = z.object({
  sessionId: z.string().min(1),
  promptId: z.string().min(1),
  prompt: z.array(promptBlockSchema).min(1),
});
export type PlatformUpdateQueuedParams = z.infer<
  typeof platformUpdateQueuedParamsSchema
>;

export const platformRemoveQueuedParamsSchema = z.object({
  sessionId: z.string().min(1),
  promptId: z.string().min(1),
});

export const platformSteerQueuedParamsSchema = z.object({
  sessionId: z.string().min(1),
  promptId: z.string().min(1),
});

export const platformRewriteFromParamsSchema = z
  .object({
    sessionId: z.string().min(1),
    mode: z.enum(["rewind", "fork"]),
    messageId: z.string().min(1),
    upToMessageId: z.string().min(1).nullable().optional(),
    prompt: z.array(promptBlockSchema).min(1).optional(),
    promptId: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
  })
  .refine((p) => (p.prompt === undefined) === (p.promptId === undefined), {
    message: "prompt and promptId come together",
  });
export type PlatformRewriteFromParams = z.infer<
  typeof platformRewriteFromParamsSchema
>;
