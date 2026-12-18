import type { ClientConnection } from "@agentclientprotocol/sdk";
import type { PlatformUndeliveredPrompt } from "api-server-api";

import { queryClient } from "../../../query-client.js";
import { isConnectionClosed } from "../../acp/close-race.js";
import { resendOf } from "../../acp/session-projection.js";
import { buildPromptBlocks } from "../../acp/utils.js";
import { acpSessionsKeys } from "../api/keys.js";
import { draftKey } from "./draft-key.js";
import type { PromptDelivery } from "./prompt-delivery.js";
import {
  beginSendInFlight,
  endSendInFlight,
  sendInFlight,
} from "./sends-in-flight.js";
import { uiPromptRequest } from "./session-requests.js";
import type { MemberChannel } from "./shared-connection.js";
import {
  forgetSending,
  forgetUndelivered,
  rememberUndelivered,
  SENDING_REASON,
  undeliveredRecordOf,
} from "./undelivered-store.js";

export interface SentPrompt {
  promptId: string;
  queued: boolean;
}

export type PromptBlocks =
  | Awaited<ReturnType<typeof buildPromptBlocks>>
  | PlatformUndeliveredPrompt["blocks"];

interface FollowerSendsDeps {
  agentId: string;
  channel: Pick<MemberChannel, "live" | "nextOpen" | "isOpen">;
  delivery: PromptDelivery;
  closed: () => boolean;
  entered: (promptId: string) => boolean;
  waits: (promptId: string) => boolean;
  harnessOf: (sessionId: string) => string | undefined;
}

interface SendProgress {
  issued?: () => void;
  running?: () => void;
}

export interface FollowerSends {
  send: (
    sessionId: string,
    text: string,
    progress?: SendProgress,
  ) => Promise<SentPrompt>;
  promptOf: (promptId: string) => PromptBlocks | undefined;
  resend: (sessionId: string, record: PlatformUndeliveredPrompt) => void;
  accepted: (promptId: string, queued: boolean) => void;
  running: (promptId: string) => void;
  closeAll: () => void;
}

class SendClosedError extends Error {
  readonly name = "SendClosedError";
}

const asError = (err: unknown): Error =>
  err instanceof Error ? err : new Error(String(err));

function isDuplicate(answer: unknown): boolean {
  return (
    (answer as { _meta?: { platform?: { duplicate?: unknown } } } | null)?._meta
      ?.platform?.duplicate === true
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A follower's sends, with the chat's delivery
 * guarantees: each prompt has its own id and a Send Record from the moment it
 * is sent until the runtime accepts it, and a send counts as done when the
 * runtime accepts or starts it, or answers that it already holds it. A
 * prompt whose socket dropped before that goes again under the same id once
 * a new socket is open, so the runtime runs it once; one the runtime refuses,
 * or never confirms within the chat's wait, fails and loses its record, since
 * whoever sent it was told. A send cut short by its follower's close keeps
 * its record, and the next load sends it again. Each send tells its caller
 * when its request went out and when its prompt runs, started or waiting
 * behind a running reply, or ended: a cancel reaches the harness, not the
 * runtime's queue, so it stops only a prompt that runs.
 */
export function createFollowerSends(deps: FollowerSendsDeps): FollowerSends {
  const { agentId, channel, delivery } = deps;
  const accepting = new Map<string, (queued: boolean) => void>();
  const cutting = new Map<string, () => void>();
  const runs = new Map<string, () => void>();
  const prompts = new Map<string, PromptBlocks>();

  const deliver = (
    sessionId: string,
    promptId: string,
    prompt: PromptBlocks,
    progress: SendProgress = {},
  ): Promise<SentPrompt> => {
    const key = draftKey(agentId, sessionId);
    const issued = progress.issued ?? (() => {});
    const running = progress.running ?? (() => {});
    if (sendInFlight(promptId)) {
      issued();
      running();
      return Promise.reject(new Error("This message is already on its way"));
    }
    beginSendInFlight(promptId);
    prompts.set(promptId, prompt);
    runs.set(promptId, running);
    return new Promise<SentPrompt>((resolve, reject) => {
      let settled = false;
      const finish = (outcome: SentPrompt | Error, keepRecord = false) => {
        if (settled) return;
        settled = true;
        accepting.delete(promptId);
        cutting.delete(promptId);
        delivery.endSend(promptId);
        if (!(outcome instanceof Error)) {
          resolve(outcome);
          return;
        }
        if (!keepRecord) forgetUndelivered(key, promptId);
        issued();
        running();
        reject(outcome);
      };
      accepting.set(promptId, (queued) => finish({ promptId, queued }));
      cutting.set(promptId, () =>
        finish(new SendClosedError("The conversation was closed"), true),
      );
      delivery.beginSend(
        promptId,
        () =>
          deps.entered(promptId)
            ? finish({ promptId, queued: false })
            : finish(
                new Error(
                  "Not delivered — the agent never confirmed it received this message.",
                ),
              ),
        { waking: !channel.isOpen() },
      );
      const harness = deps.harnessOf(sessionId);
      const request = uiPromptRequest(sessionId, prompt, {
        promptId,
        ...(harness !== undefined && { harness }),
      });
      const run = async () => {
        let live: ClientConnection = await channel.live();
        for (;;) {
          try {
            const turn: Promise<unknown> = live.agent.request(
              "session/prompt",
              request,
            );
            issued();
            const answer = await turn;
            forgetSending(key, promptId);
            finish({
              promptId,
              queued: isDuplicate(answer) && deps.waits(promptId),
            });
            return;
          } catch (err) {
            if (settled || deps.closed()) return;
            if (!isConnectionClosed(err)) throw err;
            live = await channel.nextOpen();
          }
        }
      };
      run()
        .catch((err: unknown) => finish(asError(err), deps.closed()))
        .finally(() => {
          endSendInFlight(promptId);
          prompts.delete(promptId);
          runs.delete(promptId);
          issued();
          running();
          void queryClient.invalidateQueries({
            queryKey: acpSessionsKeys.agent(agentId),
          });
        });
    });
  };

  return {
    send: async (sessionId, text, progress) => {
      const prompt = await buildPromptBlocks(
        agentId,
        sessionId,
        text,
        undefined,
      );
      const promptId = crypto.randomUUID();
      rememberUndelivered(
        draftKey(agentId, sessionId),
        undeliveredRecordOf({
          id: promptId,
          text,
          reason: SENDING_REASON,
          recordedAt: new Date().toISOString(),
        }),
      );
      return deliver(sessionId, promptId, prompt, progress);
    },
    resend: (sessionId, record) => {
      if (record.reason !== SENDING_REASON || sendInFlight(record.id)) return;
      deliver(sessionId, record.id, resendOf(record).blocks).catch(() => {});
    },
    promptOf: (promptId) => prompts.get(promptId),
    accepted: (promptId, queued) => accepting.get(promptId)?.(queued),
    running: (promptId) => runs.get(promptId)?.(),
    closeAll: () => {
      for (const cut of [...cutting.values()]) cut();
    },
  };
}
