import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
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
  sameAccount,
  picker,
}: {
  flowId: string;
  sameAccount: boolean;
  picker: ReactNode;
}) {
  const brand = getBrand();
  const [timedOut, setTimedOut] = useState(false);
  const assistant = useQuery({
    ...trpc.assistants.state.queryOptions(),
    refetchInterval: (query) =>
      query.state.data?.ready || timedOut ? false : 2_000,
  });
  const agentId = assistant.data?.ready ? assistant.data.agentId : null;
  useEffect(() => {
    if (agentId) return;
    const timer = setTimeout(() => setTimedOut(true), ASSISTANT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [agentId]);
  const agentName =
    useAgents().data?.list.find((a) => a.id === agentId)?.name ??
    brand.assistantName;
  const bind = useBindSlackChannel();

  const step = onboardStep({
    assistantReady: agentId !== null,
    sameAccount,
    timedOut,
    bind: bind.status,
    bindErrorCode: (bind.error as { data?: { code?: string } } | null)?.data
      ?.code,
  });
  const { mutate } = bind;
  /* UNIT_BOUNDARY_DESCRIPTION: the automatic bind is sent once per page, also when an effect runs twice. */
  const submitted = useRef(false);
  useEffect(() => {
    if (step !== "auto" || !agentId || submitted.current) return;
    submitted.current = true;
    mutate({ agentId, flowId });
  }, [step, agentId, flowId, mutate]);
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
  if (step === "confirm" && agentId)
    return (
      <BindPage
        messenger="slack"
        title={`Connect ${agentName} to your Slack DM`}
        narrow
      >
        <div className="mt-6 flex flex-col items-start gap-6 text-sm text-muted-foreground">
          <p>
            Whoever writes in the DM this link came from uses {agentName} on
            your account. Continue only if you pressed Get started in your own
            DM with <CommandChip>@{brand.name}</CommandChip>.
          </p>
          <Button onClick={() => bind.mutate({ agentId, flowId })}>
            Connect
          </Button>
        </div>
      </BindPage>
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
