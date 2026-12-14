import { z } from "zod";

export const SPEND_DAILY_MAX_DAYS = 366;

export const MICROS_PER_UNIT = 1_000_000;

export const PLATFORM_REFUSAL_HEADER = "x-platform-refusal";

export const SPEND_LIMIT_MAX_MICROS = 1_000_000 * MICROS_PER_UNIT;

export const spendUnitSchema = z.enum(["usd", "usd_list", "bobcoin", "free"]);

const utcDaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "a UTC day must look like 2026-10-13")
  .refine(
    (day) => {
      const time = Date.parse(`${day}T00:00:00Z`);
      return (
        !Number.isNaN(time) && new Date(time).toISOString().startsWith(day)
      );
    },
    { message: "not a valid UTC day" },
  );

function checkDayRange(
  input: { from: string; to: string },
  ctx: z.RefinementCtx,
): void {
  const days =
    (Date.parse(`${input.to}T00:00:00Z`) -
      Date.parse(`${input.from}T00:00:00Z`)) /
      86_400_000 +
    1;
  if (days < 1) {
    ctx.addIssue({
      code: "custom",
      path: ["from"],
      message: "from must be on or before to",
    });
  } else if (days > SPEND_DAILY_MAX_DAYS) {
    ctx.addIssue({
      code: "custom",
      path: ["from"],
      message: `at most ${SPEND_DAILY_MAX_DAYS} days`,
    });
  }
}

export const spendDailyInputSchema = z
  .object({
    agentId: z.string().min(1).optional(),
    from: utcDaySchema,
    to: utcDaySchema,
  })
  .superRefine(checkDayRange);

export const CALL_ROWS_RETENTION_DAYS = 30;

const instantSchema = z.string().datetime({ offset: true });

export const spendAtWindowSchema = z
  .object({ fromAt: instantSchema, toAt: instantSchema })
  .superRefine((at, ctx) => {
    const span = Date.parse(at.toAt) - Date.parse(at.fromAt);
    if (span <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["fromAt"],
        message: "fromAt must be before toAt",
      });
    } else if (span > SPEND_DAILY_MAX_DAYS * 86_400_000) {
      ctx.addIssue({
        code: "custom",
        path: ["fromAt"],
        message: `at most ${SPEND_DAILY_MAX_DAYS} days`,
      });
    }
  });

export const spendBreakdownInputSchema = z.union([
  spendDailyInputSchema,
  z.object({
    agentId: z.string().min(1).optional(),
    at: spendAtWindowSchema,
  }),
]);

export const SPEND_SUB_AGENTS_PAGE = 50;
export const SPEND_SUB_AGENTS_MAX = 10_000;

export const spendSubAgentsInputSchema = z
  .object({
    agentId: z.string().min(1),
    from: utcDaySchema,
    to: utcDaySchema,
    limit: z.number().int().min(1).max(SPEND_SUB_AGENTS_MAX),
  })
  .superRefine(checkDayRange);

export const SPEND_SESSIONS_MAX = 200;
export const SPEND_SESSIONS_DEFAULT_LIMIT = 50;

export const spendSessionsInputSchema = z
  .object({
    agentId: z.string().min(1),
    from: utcDaySchema.optional(),
    to: utcDaySchema.optional(),
    at: spendAtWindowSchema.optional(),
    sessionIds: z.array(z.string().min(1)).max(SPEND_SESSIONS_MAX).optional(),
    limit: z.number().int().min(1).max(SPEND_SESSIONS_MAX).optional(),
  })
  .superRefine((input, ctx) => {
    if (input.at && (input.from || input.to)) {
      ctx.addIssue({
        code: "custom",
        path: ["at"],
        message: "give at or from/to, not both",
      });
    }
    if (input.from && input.to && input.from > input.to) {
      ctx.addIssue({
        code: "custom",
        path: ["from"],
        message: "from must be on or before to",
      });
    }
  });

export const SPEND_CALLS_MAX = 1000;

export const spendCallsInputSchema = z.object({
  agentId: z.string().min(1),
  routerCallIds: z
    .array(z.string().min(1).max(128))
    .min(1)
    .max(SPEND_CALLS_MAX),
});

export const SPEND_TURNS_MAX_WINDOWS = 200;
export const SPEND_TURNS_MAX_SPAN_DAYS = 31;

export const spendTurnsInputSchema = z
  .object({
    agentId: z.string().min(1),
    sessionId: z.string().min(1).optional(),
    windows: z
      .array(z.object({ from: instantSchema, to: instantSchema }))
      .min(1)
      .max(SPEND_TURNS_MAX_WINDOWS),
  })
  .superRefine((input, ctx) => {
    const froms = input.windows.map((w) => Date.parse(w.from));
    const tos = input.windows.map((w) => Date.parse(w.to));
    if (input.windows.some((_, i) => tos[i]! < froms[i]!)) {
      ctx.addIssue({
        code: "custom",
        path: ["windows"],
        message: "a window ends before it starts",
      });
    } else if (
      Math.max(...tos) - Math.min(...froms) >
      SPEND_TURNS_MAX_SPAN_DAYS * 86_400_000
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["windows"],
        message: `the windows span at most ${SPEND_TURNS_MAX_SPAN_DAYS} days`,
      });
    }
  });

export const spendAgentLimitScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agent"), agentId: z.string().min(1) }),
  z.object({
    kind: z.literal("connection"),
    agentId: z.string().min(1),
    connectionId: z.string().min(1),
  }),
]);

export const spendAccountLimitScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("owner") }),
  z.object({
    kind: z.literal("owner-connection"),
    connectionId: z.string().min(1),
  }),
]);

export const spendLimitScopeSchema = z.discriminatedUnion("kind", [
  ...spendAgentLimitScopeSchema.options,
  ...spendAccountLimitScopeSchema.options,
]);

/* UNIT_BOUNDARY_DESCRIPTION: whether a limit is one for all agents of an account, which is set on the account and never on an Agent. */
export function isAccountLimitScope(
  scope: z.infer<typeof spendLimitScopeSchema>,
): scope is z.infer<typeof spendAccountLimitScopeSchema> {
  return scope.kind === "owner" || scope.kind === "owner-connection";
}

export const spendLimitAmountSchema = z
  .number()
  .int()
  .nonnegative()
  .max(SPEND_LIMIT_MAX_MICROS);

function decimalToMicros(text: string): number {
  const [whole = "0", fraction = ""] = text.split(".");
  return Number(whole) * MICROS_PER_UNIT + Number(fraction.padEnd(6, "0"));
}

export const spendLimitAmountTextSchema = z
  .string()
  .trim()
  .regex(
    /^\d+(\.\d{1,6})?$/,
    "an amount looks like 10 or 0.25, with at most 6 decimals",
  )
  .transform(decimalToMicros)
  .pipe(spendLimitAmountSchema);

const CENT_MICROS = MICROS_PER_UNIT / 100;

const spendCeilingAmountSchema = z
  .number()
  .int()
  .nonnegative()
  .max(10_000_000 * MICROS_PER_UNIT - CENT_MICROS)
  .multipleOf(CENT_MICROS);

export const spendCeilingUsdTextSchema = z
  .string()
  .trim()
  .regex(
    /^\d{1,7}(\.\d{1,2})?$/,
    "a ceiling looks like 50 or 12.50: dollars with at most 7 digits and 2 decimals",
  )
  .transform(decimalToMicros)
  .pipe(spendCeilingAmountSchema);

export const spendStatusInputSchema = z
  .object({ agentId: z.string().min(1).optional() })
  .optional();

export const spendSetLimitInputSchema = z.object({
  scope: spendAgentLimitScopeSchema,
  amountMicros: spendLimitAmountSchema.nullable(),
});

export const spendSetAccountLimitInputSchema = z.object({
  scope: spendAccountLimitScopeSchema,
  amountMicros: spendLimitAmountSchema.nullable(),
});

export const spendLimitStateSchema = z.enum(["ok", "warn", "reached"]);

export const spendCeilingSourceSchema = z.enum(["default", "operator"]);

export const spendCeilingUserSchema = z.union([
  z.object({
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  }),
  z.object({ ownerSub: z.string().min(1) }),
]);

export const spendCeilingSetInputSchema = z.object({
  user: spendCeilingUserSchema,
  amountMicros: spendCeilingAmountSchema.nullable(),
});
