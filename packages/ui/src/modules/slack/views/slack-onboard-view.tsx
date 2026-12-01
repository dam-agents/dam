import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";

import { Spinner } from "@/components/ui/spinner";

import { getBrand } from "../../../brand.js";
import { trpc } from "../../../trpc.js";
import { useAgents } from "../../agents/api/queries.js";
import { BindPage } from "../../agents/components/bind/bind-page.js";
import { BindSuccessPage } from "../../agents/components/bind/bind-success-page.js";
import { CommandChip } from "../../agents/components/bind/command-chip.js";
import { useBindSlackChannel } from "../api/mutations.js";
import { onboardStep } from "../lib/bind-flow.js";

/* UNIT_BOUNDARY_DESCRIPTION: a new person's assistant is made at their first request after the Terms, so the page waits for it this long before it offers the picker instead. */
const ASSISTANT_WAIT_MS = 30_000;

export function SlackOnboardView({
  flowId,
  picker,
}: {
  flowId: string;
  picker: ReactNode;
}) {
  const brand = getBrand();
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setTimedOut(true), ASSISTANT_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const assistant = useQuery({
    ...trpc.assistants.state.queryOptions(),
    refetchInterval: (query) => (query.state.data?.ready ? false : 2_000),
  });
  const agentId = assistant.data?.ready ? assistant.data.agentId : null;
  const agentName =
    useAgents().data?.list.find((a) => a.id === agentId)?.name ??
    brand.assistantName;
  const bind = useBindSlackChannel();
  const { isIdle, mutate } = bind;
  useEffect(() => {
    if (agentId && isIdle) mutate({ agentId, flowId });
  }, [agentId, isIdle, mutate, flowId]);

  const step = onboardStep({
    assistantReady: agentId !== null,
    timedOut,
    bind: bind.status,
    bindErrorCode: (bind.error as { data?: { code?: string } } | null)?.data
      ?.code,
  });
  if (step === "picker") return <>{picker}</>;
  if (step === "done")
    return (
      <BindSuccessPage messenger="slack" title="You can go back to Slack">
        <p>
          {agentName} says hello in your DM with{" "}
          <CommandChip>@{brand.name}</CommandChip> and answers what you wrote
          there.
        </p>
      </BindSuccessPage>
    );
  return (
    <BindPage
      messenger="slack"
      title={`Connecting ${agentName} to your Slack DM`}
      narrow
    >
      <Spinner />
    </BindPage>
  );
}
