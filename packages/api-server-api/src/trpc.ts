import { initTRPC, TRPCError } from "@trpc/server";
import type { Scope } from "./scopes.js";
import { actingAgentOf } from "./context.js";
import type { ApiContext } from "./context.js";
import { hasOversizedArray, OVERSIZED_ARRAY_MESSAGE } from "./input-bounds.js";
import { storageFullSchema } from "./modules/budgets/schemas.js";
import type { BudgetStorageFull } from "./modules/budgets/types.js";
import { scanFailureSchema } from "./modules/skills/schemas.js";
import { PRE_TERMS_PROCEDURES } from "./modules/terms/types.js";
import { withTrpcTelemetry } from "./trpc-telemetry.js";

function extractScanFailure(cause: unknown): unknown {
  if (!cause || typeof cause !== "object" || !("scanFailure" in cause)) return;
  const parsed = scanFailureSchema.safeParse(
    (cause as { scanFailure: unknown }).scanFailure,
  );
  return parsed.success ? parsed.data : undefined;
}

function extractStorageFull(cause: unknown): BudgetStorageFull | undefined {
  if (!cause || typeof cause !== "object" || !("storageFull" in cause)) return;
  const parsed = storageFullSchema.safeParse(
    (cause as { storageFull: unknown }).storageFull,
  );
  return parsed.success ? parsed.data : undefined;
}

function isTermsStaleCause(cause: unknown): boolean {
  return (
    !!cause &&
    typeof cause === "object" &&
    "termsStale" in cause &&
    (cause as { termsStale: unknown }).termsStale === true
  );
}

const PG_INVALID_TEXT_REPRESENTATION = "22P02";
const PG_CHARACTER_NOT_IN_REPERTOIRE = "22021";
const PG_UNTRANSLATABLE_CHARACTER = "22P05";
const PG_UNIQUE_VIOLATION = "23505";
const PG_ERRORS: Record<string, { code: TRPCError["code"]; message: string }> =
  {
    [PG_INVALID_TEXT_REPRESENTATION]: {
      code: "BAD_REQUEST",
      message: "malformed identifier",
    },
    [PG_CHARACTER_NOT_IN_REPERTOIRE]: {
      code: "BAD_REQUEST",
      message: "unsupported character in input",
    },
    [PG_UNTRANSLATABLE_CHARACTER]: {
      code: "BAD_REQUEST",
      message: "unsupported character in input",
    },
    [PG_UNIQUE_VIOLATION]: { code: "CONFLICT", message: "already exists" },
  };

function pgErrorCode(err: unknown): string | undefined {
  let e = err;
  for (let depth = 0; depth < 3 && e instanceof Error; depth++) {
    if ("code" in e && typeof e.code === "string") return e.code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

const REDACTED_MESSAGES: Partial<Record<TRPCError["code"], string>> = {
  INTERNAL_SERVER_ERROR: "internal server error",
  UNSUPPORTED_MEDIA_TYPE: "unsupported content-type",
};

/* UNIT_BOUNDARY_DESCRIPTION: What a procedure says about itself for a reader: the scope it needs and where it applies. It is a label only. The check is the middleware that the same declaration builds, and nothing reads this to decide a request. */
export interface ProcedureMeta {
  needs?: Scope;
  on?: "agent" | "across" | "account";
}

const tBase = initTRPC
  .context<ApiContext>()
  .meta<ProcedureMeta>()
  .create({
    errorFormatter: ({ shape, error }) => {
      const scanFailure = extractScanFailure(error.cause);
      const storageFull = extractStorageFull(error.cause);
      return {
        ...shape,
        message: REDACTED_MESSAGES[error.code] ?? shape.message,
        data: {
          ...shape.data,
          stack: undefined,
          ...(scanFailure ? { scanFailure } : {}),
          ...(storageFull ? { storageFull } : {}),
          ...(isTermsStaleCause(error.cause)
            ? { termsStale: true as const }
            : {}),
        },
      };
    },
  });

const termsProven = new WeakSet<ApiContext>();

export function markTermsProven(ctx: ApiContext): void {
  termsProven.add(ctx);
}

const guards = initTRPC.create();

export const mapPgErrors = guards.middleware(async ({ next }) => {
  const result = await next();
  if (result.ok) return result;
  const mapped = PG_ERRORS[pgErrorCode(result.error.cause) ?? ""];
  if (!mapped) return result;
  throw new TRPCError({ ...mapped, cause: result.error.cause });
});

export const rejectOversizedArrays = guards.middleware(
  async ({ getRawInput, next }) => {
    if (hasOversizedArray(await getRawInput())) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: OVERSIZED_ARRAY_MESSAGE,
      });
    }
    return next();
  },
);

const requireTermsAccepted = tBase.middleware(async ({ ctx, path, next }) => {
  if (PRE_TERMS_PROCEDURES.has(path)) return next();
  if (!termsProven.has(ctx)) {
    if (!(await ctx.terms.isAccepted(ctx.user.sub))) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "terms not accepted",
        cause: { termsStale: true },
      });
    }
    termsProven.add(ctx);
  }
  return next();
});

const guarded = tBase.procedure
  .use(({ path, type, next }) => withTrpcTelemetry(path, type, next))
  .use(rejectOversizedArrays)
  .use(mapPgErrors)
  .use(requireTermsAccepted);

/* UNIT_BOUNDARY_DESCRIPTION: what a caller reads when its key belongs to an Agent and the procedure is not one an Agent's key may call. The `dam` CLI inside an Agent prints it, so the Agent can tell its user why the command did nothing. */
export const AGENT_KEY_NOT_HERE =
  "An agent's key acts on its own agent and its sub-agents, never on the owner's account.";

const refuseAgentKey = tBase.middleware(({ ctx, next }) => {
  if (actingAgentOf(ctx.user) !== undefined)
    throw new TRPCError({ code: "FORBIDDEN", message: AGENT_KEY_NOT_HERE });
  return next();
});

/* UNIT_BOUNDARY_DESCRIPTION: the start of a procedure that a key belonging to an Agent may call. Only the declarations that check such a key by the scopes it holds start here: `actsOnAgent` and `acrossAgents`. Every other procedure starts from `t.procedure`, which refuses such a key, so a new procedure is closed to an Agent's key until it is declared with one of those two. */
export const procedureAnAgentKeyMayCall = guarded;

export const t = {
  ...tBase,
  procedure: guarded.use(refuseAgentKey),
};
