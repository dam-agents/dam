import type { SpendBreakdown } from "api-server-api";
import type { ReactNode } from "react";

import { Card } from "@/components/ui/card";

import {
  API_CALLS,
  MODEL_TIME,
  MODEL_TIME_HELP,
  TOKENS_IN_OUT,
} from "../lib/copy.js";
import { durationSegments, formatTokens } from "../lib/format.js";
import { HelpTip } from "./help-tip.js";

function Sub({ children }: { children: ReactNode }) {
  return <span className="text-sm text-muted-foreground/70">{children}</span>;
}

function Stat({
  label,
  help,
  children,
}: {
  label: string;
  help?: string;
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0 p-4">
      <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
        {label}
        {help && <HelpTip content={help} />}
      </dt>
      <dd className="mt-1.5 font-mono text-2xl font-semibold leading-none tracking-[-0.02em] tabular-nums text-foreground">
        {children}
      </dd>
    </Card>
  );
}

function TokensInOut({
  tokensIn,
  tokensOut,
}: {
  tokensIn: number;
  tokensOut: number;
}) {
  return (
    <>
      {formatTokens(tokensIn)}
      <wbr />
      <Sub>
        <span className="whitespace-nowrap">
          <span className="mx-1">/</span>
          {formatTokens(tokensOut)}
        </span>
      </Sub>
    </>
  );
}

function Duration({ ms }: { ms: number }) {
  return (
    <>
      {durationSegments(ms).map((segment, i) =>
        segment.unit ? (
          <Sub key={i}>{segment.text}</Sub>
        ) : (
          <span key={i}>{segment.text}</span>
        ),
      )}
    </>
  );
}

export function MeasuredStatCards({
  totals,
  modelTimeMs,
}: {
  totals: SpendBreakdown["totals"];
  modelTimeMs: number;
}) {
  const sum = (count: (row: SpendBreakdown["totals"][number]) => number) =>
    totals.reduce((total, row) => total + count(row), 0);
  const tokensIn = sum(
    (row) =>
      row.uncachedInputTokens +
      row.cacheReadTokens +
      row.cacheWrite5mTokens +
      row.cacheWrite1hTokens,
  );
  return (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3">
      <Stat label={API_CALLS}>
        {sum((row) => row.calls).toLocaleString("en-US")}
      </Stat>
      <Stat label={TOKENS_IN_OUT}>
        <TokensInOut
          tokensIn={tokensIn}
          tokensOut={sum((row) => row.outputTokens)}
        />
      </Stat>
      <Stat label={MODEL_TIME} help={MODEL_TIME_HELP}>
        <Duration ms={modelTimeMs} />
      </Stat>
    </dl>
  );
}
