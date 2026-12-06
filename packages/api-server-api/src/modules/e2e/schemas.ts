import { z } from "zod";

export const scriptEntrySchema = z
  .object({
    delayMs: z.number().int().nonnegative().optional(),
    sessionUpdate: z.record(z.string(), z.unknown()),
  })
  .strict();

export const scriptFileSchema = z
  .object({
    path: z.string().min(1),
    content: z.string(),
  })
  .strict();

export const setScriptInputSchema = z
  .object({
    entries: z.array(scriptEntrySchema),
    files: z.array(scriptFileSchema).optional(),
    stopReason: z.string().default("end_turn"),
  })
  .strict();

export const receivedPromptSchema = z
  .object({
    sessionId: z.string(),
    receivedAt: z.string(),
    prompt: z.unknown().optional(),
  })
  .strict();

export const getReceivedPromptsResultSchema = z
  .object({
    prompts: z.array(receivedPromptSchema),
  })
  .strict();

export const resetResultSchema = z.object({ ok: z.literal(true) }).strict();

export const e2eAgentIdInputSchema = z
  .object({ agentId: z.string().min(1) })
  .strict();

export const e2eSetScriptInputSchema = z
  .object({
    agentId: z.string().min(1),
    script: setScriptInputSchema,
  })
  .strict();

export const getEnvResultSchema = z
  .object({ value: z.string().optional() })
  .strict();

export const performFetchResultSchema = z
  .object({
    status: z.number().int(),
    body: z.string(),
  })
  .strict();

export const e2eGetEnvInputSchema = z
  .object({
    agentId: z.string().min(1),
    name: z.string().min(1),
  })
  .strict();

// UNIT_BOUNDARY_DESCRIPTION: how long the api-server waits for one control call to a mock agent. An env change recycles the harness, and a control frame in flight at that moment is dropped without a reply while the socket stays open; without a bound the call waits forever. It is above the mock's longest call, a 30 s harness spawn.
export const E2E_CONTROL_CALL_TIMEOUT_MS = 45_000;

// UNIT_BOUNDARY_DESCRIPTION: the longest a performFetch may wait for its answer. It stays below the control call's bound, so the fetch ends, with its own status, before the control call around it gives up.
export const E2E_PERFORM_FETCH_MAX_TIMEOUT_MS =
  E2E_CONTROL_CALL_TIMEOUT_MS - 5_000;

export const e2ePerformFetchInputSchema = z
  .object({
    agentId: z.string().min(1),
    url: z.string().url(),
    headers: z.record(z.string(), z.string()).optional(),
    timeoutMs: z
      .number()
      .int()
      .positive()
      .max(E2E_PERFORM_FETCH_MAX_TIMEOUT_MS)
      .optional(),
  })
  .strict();

export const e2eSpawnInvocationInputSchema = z
  .object({
    agentId: z.string().min(1),
    prompt: z.string().min(1).optional(),
    schema: z.record(z.string(), z.unknown()).optional(),
    script: z.string().min(1).optional(),
    harness: z.string().min(1).optional(),
    image: z.string().min(1).optional(),
    connections: z.array(z.string()).optional(),
    harnessConfig: z.object({ model: z.string().min(1) }).strict().optional(),
    ttlMs: z.number().int().positive().optional(),
  })
  .strict();

export const spawnInvocationResultSchema = z
  .object({ id: z.string().min(1) })
  .strict();

export const slackFireMentionInputSchema = z
  .object({
    user: z.string().min(1),
    channel: z.string().min(1),
    ts: z.string().min(1),
    threadTs: z.string().optional(),
    text: z.string(),
    teamId: z.string().optional(),
  })
  .strict();

export const slackFireMessageInputSchema = slackFireMentionInputSchema;

export const slackFireCommandInputSchema = z
  .object({
    text: z.string(),
    userId: z.string().min(1),
    channelId: z.string().min(1),
  })
  .strict();

export const slackFireCommandResultSchema = z
  .object({ ack: z.string() })
  .strict();

const fakeSlackChannelSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    botIsMember: z.boolean(),
  })
  .strict();

export const slackConnectWorkspaceInputSchema = z
  .object({
    teamId: z.string().min(1),
    teamName: z.string().optional(),
    botToken: z.string().min(1),
    channels: z.array(fakeSlackChannelSchema),
  })
  .strict();

export const slackSetChannelsInputSchema = z
  .object({ channels: z.array(fakeSlackChannelSchema) })
  .strict();

export const slackAddMemberInputSchema = z
  .object({
    slackUserId: z.string().min(1),
    channelId: z.string().min(1),
    teamId: z.string().optional(),
    linkToCaller: z.boolean().default(true),
  })
  .strict();

export const slackConnectWorkspaceResultSchema = z
  .object({ ok: z.literal(true), secretPath: z.string() })
  .strict();

export const slackImportHelmTokenInputSchema = z
  .object({ teamId: z.string().min(1), botToken: z.string().min(1) })
  .strict();

export const slackRenewTokensInputSchema = z
  .object({ advanceSeconds: z.number().int().min(0) })
  .strict();

export const slackTokenStateInputSchema = z
  .object({ teamId: z.string().min(1) })
  .strict();

export const slackTokenStateResultSchema = z
  .object({ token: z.string().nullable(), live: z.boolean() })
  .strict();

export const slackOutboundRecordSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("message"),
      teamId: z.string(),
      channel: z.string(),
      text: z.string(),
      threadTs: z.string().optional(),
      replyBroadcast: z.boolean().optional(),
      unfurlLinks: z.boolean().optional(),
      unfurlMedia: z.boolean().optional(),
      username: z.string().optional(),
      iconUrl: z.string().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("ephemeral"),
      teamId: z.string(),
      channel: z.string(),
      user: z.string(),
      text: z.string(),
      threadTs: z.string().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("reaction"),
      teamId: z.string(),
      channel: z.string(),
      ts: z.string(),
      name: z.string(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("upload"),
      teamId: z.string(),
      channelId: z.string(),
      filename: z.string(),
      threadTs: z.string().optional(),
      text: z.string().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("stream_stop"),
      teamId: z.string(),
      channel: z.string(),
      ts: z.string(),
      text: z.string().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("status"),
      teamId: z.string(),
      channel: z.string(),
      threadTs: z.string(),
      status: z.string(),
    })
    .strict(),
]);

export const slackReadOutboundResultSchema = z
  .object({ records: z.array(slackOutboundRecordSchema) })
  .strict();
