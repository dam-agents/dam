import { randomUUID } from "node:crypto";
import { z } from "zod";
import { NotSentError, type RedisBus } from "./redis-bus.js";

export interface BusRpc<Req, Res> {
  call(request: Req, opts?: { timeoutMs?: number }): Promise<Res>;
  serve(handler: (request: Req) => Promise<Res>): () => void;
  close(): void;
}

type Envelope<T> = {
  id: string;
  replyTo: string;
  body: T;
  expiresAt?: number;
};
type Reply<T> =
  { id: string; ok: true; body: T } | { id: string; ok: false; error: string };

const envelopeSchema = z.object({
  id: z.string(),
  replyTo: z.string(),
  body: z.unknown(),
  expiresAt: z.number().optional(),
});
const replySchema = z.union([
  z.object({ id: z.string(), ok: z.literal(true), body: z.unknown() }),
  z.object({ id: z.string(), ok: z.literal(false), error: z.string() }),
]);
const CLOCK_SKEW_MARGIN_MS = 1_000;

function expired(expiresAt: number | undefined, now: number): boolean {
  return expiresAt !== undefined && now >= expiresAt - CLOCK_SKEW_MARGIN_MS;
}

export function createBusRpc<Req, Res>(opts: {
  bus: RedisBus;
  service: string;
  timeoutMs?: number;
  claim?: (requestId: string) => Promise<boolean>;
  requestSchema?: z.ZodType<Req>;
}): BusRpc<Req, Res> {
  const defaultTimeoutMs = opts.timeoutMs ?? 15_000;
  const requestChannel = `rpc:${opts.service}`;
  const replyChannel = `rpc:${opts.service}:reply:${randomUUID()}`;

  const pending = new Map<
    string,
    {
      resolve: (v: Res) => void;
      reject: (e: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  const unsubscribeReplies = opts.bus.subscribe(replyChannel, (payload) => {
    let reply: Reply<Res>;
    try {
      reply = replySchema.parse(JSON.parse(payload)) as Reply<Res>;
    } catch {
      return;
    }
    const waiter = pending.get(reply.id);
    if (!waiter) return;
    pending.delete(reply.id);
    clearTimeout(waiter.timer);
    if (reply.ok) waiter.resolve(reply.body);
    else waiter.reject(new Error(reply.error));
  });

  return {
    call(request, callOpts) {
      const timeoutMs = callOpts?.timeoutMs ?? defaultTimeoutMs;
      const id = randomUUID();
      const expiresAt = Date.now() + timeoutMs;
      return new Promise<Res>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(
            new Error(`${opts.service} rpc timed out after ${timeoutMs}ms`),
          );
        }, timeoutMs);
        timer.unref?.();
        pending.set(id, { resolve, reject, timer });
        opts.bus
          .publishNow(
            requestChannel,
            JSON.stringify({
              id,
              replyTo: replyChannel,
              body: request,
              expiresAt,
            } satisfies Envelope<Req>),
          )
          .catch((err: unknown) => {
            if (!(err instanceof NotSentError)) return;
            const waiter = pending.get(id);
            if (!waiter) return;
            pending.delete(id);
            clearTimeout(waiter.timer);
            waiter.reject(
              new Error(`${opts.service} rpc not sent: ${err.message}`),
            );
          });
      });
    },

    serve(handler) {
      return opts.bus.subscribe(requestChannel, (payload) => {
        let envelope: Envelope<Req>;
        try {
          const parsed = envelopeSchema.parse(JSON.parse(payload));
          const body = opts.requestSchema
            ? opts.requestSchema.parse(parsed.body)
            : (parsed.body as Req);
          envelope = {
            id: parsed.id,
            replyTo: parsed.replyTo,
            body,
            expiresAt: parsed.expiresAt,
          };
        } catch {
          return;
        }
        if (expired(envelope.expiresAt, Date.now())) return;
        void (async () => {
          if (opts.claim) {
            let won = false;
            try {
              won = await opts.claim(envelope.id);
            } catch {
              return;
            }
            if (!won) return;
          }
          if (expired(envelope.expiresAt, Date.now())) return;
          let reply: Reply<Res>;
          try {
            reply = {
              id: envelope.id,
              ok: true,
              body: await handler(envelope.body),
            };
          } catch (err) {
            reply = {
              id: envelope.id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            };
          }
          await opts.bus.publish(envelope.replyTo, JSON.stringify(reply));
        })();
      });
    },

    close() {
      unsubscribeReplies();
      for (const { reject, timer } of pending.values()) {
        clearTimeout(timer);
        reject(new Error(`${opts.service} rpc closed`));
      }
      pending.clear();
    },
  };
}
