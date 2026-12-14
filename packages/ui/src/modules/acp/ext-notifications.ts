import {
  platformFrameMetaSchema,
  platformPromptAcceptedParamsSchema,
  platformPromptStartedParamsSchema,
  platformQueueChangedParamsSchema,
  platformRunStartedParamsSchema,
  platformSenderRecordedParamsSchema,
  platformSessionResetParamsSchema,
  platformTurnEndedParamsSchema,
  platformTurnStartedParamsSchema,
  platformVerdictRecordedParamsSchema,
} from "api-server-api";
import type { z } from "zod";

import type { AcpUpdate, FrameMeta } from "./types.js";

export function frameMetaOf(meta: unknown): FrameMeta {
  if (typeof meta !== "object" || meta === null) return {};
  const platform = (meta as Record<string, unknown>).platform;
  if (typeof platform !== "object" || platform === null) return {};
  const {
    replayFor,
    at,
    telemetryPromptId,
    model,
    turnId,
    stopReason,
    block,
    address,
    ownEcho,
  } = platform as Record<string, unknown>;
  const parsedAt = platformFrameMetaSchema.shape.at.safeParse(at);
  const parsedAddress =
    platformFrameMetaSchema.shape.address.safeParse(address);
  return {
    ...(parsedAddress.success && parsedAddress.data !== undefined
      ? { address: parsedAddress.data }
      : {}),
    ...(ownEcho === true ? { ownEcho: true } : {}),
    ...(typeof replayFor === "string" ? { replayFor } : {}),
    ...(parsedAt.success && parsedAt.data !== undefined
      ? { at: parsedAt.data }
      : {}),
    ...(typeof telemetryPromptId === "string" && telemetryPromptId !== ""
      ? { telemetryPromptId }
      : {}),
    ...(typeof model === "string" && model !== "" ? { model } : {}),
    ...(typeof turnId === "string" && turnId !== "" ? { turnId } : {}),
    ...(typeof stopReason === "string" && stopReason !== ""
      ? { stopReason }
      : {}),
    ...(Number.isSafeInteger(block) && (block as number) > 0
      ? { block: block as number }
      : {}),
  };
}

type PlatformExtUpdate = Extract<
  AcpUpdate,
  { sessionUpdate: `platform_${string}`; sessionId: string }
>;

const EXT_NOTIFICATION_SCHEMAS: ReadonlyMap<
  string,
  z.ZodType<PlatformExtUpdate>
> = new Map<string, z.ZodType<PlatformExtUpdate>>([
  [
    "platform/turnEnded",
    platformTurnEndedParamsSchema.transform((p) => ({
      sessionUpdate: "platform_turn_ended" as const,
      ...p,
    })),
  ],
  [
    "platform/promptAccepted",
    platformPromptAcceptedParamsSchema.transform((p) => ({
      sessionUpdate: "platform_prompt_accepted" as const,
      ...p,
    })),
  ],
  [
    "platform/promptStarted",
    platformPromptStartedParamsSchema.transform((p) => ({
      sessionUpdate: "platform_prompt_started" as const,
      ...p,
    })),
  ],
  [
    "platform/runStarted",
    platformRunStartedParamsSchema.transform((p) => ({
      sessionUpdate: "platform_run_started" as const,
      ...p,
    })),
  ],
  [
    "platform/queueChanged",
    platformQueueChangedParamsSchema.transform((p) => ({
      sessionUpdate: "platform_queue_changed" as const,
      ...p,
    })),
  ],
  [
    "platform/sessionReset",
    platformSessionResetParamsSchema.transform((p) => ({
      sessionUpdate: "platform_session_reset" as const,
      ...p,
    })),
  ],
  [
    "platform/senderRecorded",
    platformSenderRecordedParamsSchema.transform((p) => ({
      sessionUpdate: "platform_sender_recorded" as const,
      ...p,
    })),
  ],
  [
    "platform/turnStarted",
    platformTurnStartedParamsSchema.transform((p) => ({
      sessionUpdate: "platform_turn_started" as const,
      ...p,
    })),
  ],
  [
    "platform/verdictRecorded",
    platformVerdictRecordedParamsSchema.transform((p) => ({
      sessionUpdate: "platform_verdict_recorded" as const,
      ...p,
    })),
  ],
]);

export const PLATFORM_NOTIFICATION_METHODS: readonly string[] = [
  ...EXT_NOTIFICATION_SCHEMAS.keys(),
];

interface RoutedExtUpdate {
  update: AcpUpdate;
  sessionId: string;
  frame: FrameMeta;
}

export function routeExtNotification(
  method: string,
  params: Record<string, unknown>,
): RoutedExtUpdate | null {
  const schema = EXT_NOTIFICATION_SCHEMAS.get(method);
  if (!schema) return null;
  const parsed = schema.safeParse(params);
  if (!parsed.success) {
    console.warn(`[acp] ${method} schema mismatch:`, parsed.error.issues);
    return null;
  }
  return {
    update: parsed.data,
    sessionId: parsed.data.sessionId,
    frame: frameMetaOf(params._meta),
  };
}
