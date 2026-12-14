import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type ProcessList, processListSchema } from "agent-runtime-api";

import { agentTrpc } from "../../agents/agent-trpc.js";
import { useIsAgentOperable } from "../../agents/api/queries.js";
import { processKeys } from "./keys.js";

const LIST_POLL_MS = 5_000;
const OUTPUT_POLL_MS = 3_000;

export async function fetchProcessList(agentId: string): Promise<ProcessList> {
  return processListSchema.parse(
    await agentTrpc(agentId).processes.list.query(),
  );
}

export function useProcesses(
  agentId: string | null,
  { enabled, poll }: { enabled: boolean; poll: boolean },
) {
  const operable = useIsAgentOperable(agentId);
  return useQuery({
    queryKey: processKeys.list(agentId ?? "_none"),
    queryFn: () => fetchProcessList(agentId!),
    enabled: enabled && !!agentId && operable,
    refetchInterval: poll ? LIST_POLL_MS : false,
    staleTime: 2_000,
  });
}

export function useProcessOutput(
  agentId: string | null,
  key: string,
  running: boolean,
) {
  const operable = useIsAgentOperable(agentId);
  return useQuery({
    queryKey: processKeys.output(agentId ?? "_none", key),
    queryFn: () => agentTrpc(agentId!).processes.output.query({ key }),
    enabled: !!agentId && operable,
    refetchInterval: running ? OUTPUT_POLL_MS : false,
    placeholderData: keepPreviousData,
    retry: 0,
  });
}
