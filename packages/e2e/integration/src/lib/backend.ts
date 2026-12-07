import { expect } from "@playwright/test";
import type { AgentState } from "api-server-api";

import { baseUrl } from "../config.js";
import type { ApiClient } from "./api-client.js";
import { getAccessToken } from "./auth.js";
import {
  AGENT_NS,
  kubectl,
  kubectlWithin,
  LOOKUP_TIMEOUT_MS,
} from "./cluster.js";

const tokenMaxAgeMs = 120_000;

// UNIT_BOUNDARY_DESCRIPTION: a token minted from any account's password, reminted before the five minutes Keycloak gives it, so a spec that signs in as an account of its own reads and writes through it for as long as it runs.
export function refreshingToken(user?: {
  username: string;
  password: string;
}): () => Promise<string> {
  let token: Promise<string> | undefined;
  let mintedAt = 0;
  return () => {
    if (!token || Date.now() - mintedAt > tokenMaxAgeMs) {
      mintedAt = Date.now();
      token = getAccessToken(user);
      token.catch(() => {
        token = undefined;
      });
    }
    return token;
  };
}

export async function createAgentOn(
  api: ApiClient,
  name: string,
  templateId: string,
): Promise<string> {
  const created = await api.agents.create.mutate({ name, templateId });
  return created.id;
}

export async function waitAgentState(
  api: ApiClient,
  agentId: string,
  state: AgentState,
  {
    timeoutMs = 240_000,
    failOnError = true,
  }: { timeoutMs?: number; failOnError?: boolean } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let wait = 250; ; wait = Math.min(2_000, wait * 2)) {
    let agent: Awaited<ReturnType<typeof api.agents.get.query>>;
    try {
      agent = await api.agents.get.query({ id: agentId });
    } catch (e) {
      if (Date.now() > deadline)
        throw new Error(
          `agent ${agentId} did not reach ${state} in ${timeoutMs / 1000}s; the last read failed: ${(e as Error).message}`,
        );
      await new Promise((resolve) => setTimeout(resolve, wait));
      continue;
    }
    if (agent.state === state) return;
    if (failOnError && agent.state === "error")
      throw new Error(
        `agent ${agentId} failed on its way to ${state}: ${agent.error ?? agent.podTerminationReason ?? "no reason reported"}`,
      );
    if (Date.now() > deadline)
      throw new Error(
        `agent ${agentId} did not reach ${state} in ${timeoutMs / 1000}s; it is ${agent.state}`,
      );
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

function agentTrpcUrl(agentId: string, procedure: string): string {
  return `${baseUrl}/api/agents/${encodeURIComponent(agentId)}/trpc/${procedure}`;
}

async function mutateAgentFiles(
  token: () => Promise<string>,
  agentId: string,
  procedure: string,
  input: unknown,
  { timeoutMs = 60_000 }: { timeoutMs?: number } = {},
): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await fetch(agentTrpcUrl(agentId, `files.${procedure}`), {
      method: "POST",
      headers: {
        authorization: `Bearer ${await token()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    });
    if (res.status !== 502 || Date.now() > deadline) return res;
    console.log(
      `[e2e] files.${procedure} on ${agentId} answered 502, retrying: ${(await res.text()).slice(0, 200)}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

export async function writeHomeFile(
  token: () => Promise<string>,
  agentId: string,
  path: string,
  content: string,
): Promise<void> {
  const res = await mutateAgentFiles(token, agentId, "write", {
    path,
    content,
  });
  if (res.status !== 200)
    throw new Error(
      `writing ${path} on ${agentId} answered ${res.status}: ${(await res.text()).slice(0, 500)}`,
    );
}

export async function readHomeFile(
  token: () => Promise<string>,
  agentId: string,
  path: string,
): Promise<string> {
  const input = encodeURIComponent(JSON.stringify({ path }));
  const res = await fetch(
    `${agentTrpcUrl(agentId, "files.read")}?input=${input}`,
    {
      headers: { authorization: `Bearer ${await token()}` },
    },
  );
  const body = await res.text();
  if (res.status !== 200)
    throw new Error(
      `reading ${path} on ${agentId} answered ${res.status}: ${body.slice(0, 500)}`,
    );
  const parsed = JSON.parse(body) as {
    result: { data: { content: string; binary: boolean } };
  };
  expect(parsed.result.data.binary, `${path} read back as binary`).toBe(false);
  return parsed.result.data.content;
}

export async function expectHomeFile(
  token: () => Promise<string>,
  agentId: string,
  path: string,
  expected: string,
  { timeoutMs = 600_000 }: { timeoutMs?: number } = {},
): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          return await readHomeFile(token, agentId, path);
        } catch (e) {
          return `unreadable: ${(e as Error).message}`;
        }
      },
      {
        timeout: timeoutMs,
        intervals: [5_000],
        message: `${path} in the agent's HOME did not read back as written`,
      },
    )
    .toBe(expected);
}

function agentOwner(agentId: string): string {
  return kubectlWithin(
    LOOKUP_TIMEOUT_MS,
    "-n",
    AGENT_NS,
    "get",
    "configmaps",
    "-l",
    `agent-platform.ai/agent=${agentId}`,
    "-o",
    "jsonpath={.items[0].metadata.labels.agent-platform\\.ai/owner}",
  );
}

function runnerSelector(agentId: string): string {
  return `app.kubernetes.io/component=vm-runner,agent-platform.ai/owner=${agentOwner(agentId)}`;
}

function hostPods(selector: string): { uid: string; ready: boolean }[] {
  const out = kubectl(
    "-n",
    AGENT_NS,
    "get",
    "pod",
    "-l",
    selector,
    "-o",
    'jsonpath={range .items[*]}{.metadata.uid}{" "}{.status.conditions[?(@.type=="Ready")].status}{"\\n"}{end}',
  );
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [uid = "", ready = ""] = line.split(" ");
      return { uid, ready: ready === "True" };
    });
}

// UNIT_BOUNDARY_DESCRIPTION: the grows of the agent's machine that its VM runner logged as done, as the fields of each JSON log line: the RAM the guest booted with and the total it has once its virtio-mem driver plugged, and its agent onlined, all of the added RAM. The runner belongs to the agent's owner, so the lines are kept to the agent's own machine.
export function runnerGrows(
  agentId: string,
): { boot_mib: number; memory_mib: number }[] {
  const logs = kubectl(
    "-n",
    AGENT_NS,
    "logs",
    "-l",
    runnerSelector(agentId),
    "--tail=-1",
  );
  return logs.split("\n").flatMap((line) => {
    try {
      const { fields } = JSON.parse(line) as {
        fields?: Record<string, unknown>;
      };
      return fields?.machine === agentId &&
        fields.message === "the guest has all its added RAM online"
        ? [fields as { boot_mib: number; memory_mib: number }]
        : [];
    } catch {
      return [];
    }
  });
}

// UNIT_BOUNDARY_DESCRIPTION: the pod that hosts a vm agent's machine: its owner's VM runner, where the machine's disks, its share and its VMM are, and which is the only place the host side of a machine can be reached from. An empty result means there is no such pod, which is how a Mac host runner runs its machines, outside the cluster; the lookup ranges over the list rather than indexing it, because kubectl fails a jsonpath into an index an empty list does not have.
export function runnerPod(agentId: string): string {
  const pods = kubectlWithin(
    LOOKUP_TIMEOUT_MS,
    "-n",
    AGENT_NS,
    "get",
    "pod",
    "-l",
    runnerSelector(agentId),
    "-o",
    'jsonpath={range .items[*]}{.metadata.name}{"\\n"}{end}',
  );
  return pods.split("\n")[0];
}

// UNIT_BOUNDARY_DESCRIPTION: the owner's VM runner Deployment as the replicas it wants: `0` is a runner the controller scaled to zero once every machine of that owner had been stopped for the install's `virtualization.runner.idleScaleDown`, which leaves the owner's claim, credentials and Service behind and no pod to reach them with. It is read off the Deployment, since a scaled-down runner has no pod to answer for it.
export function runnerReplicas(agentId: string): string {
  return kubectlWithin(
    LOOKUP_TIMEOUT_MS,
    "-n",
    AGENT_NS,
    "get",
    "deployment",
    "-l",
    runnerSelector(agentId),
    "-o",
    'jsonpath={range .items[*]}{.spec.replicas}{"\\n"}{end}',
  ).split("\n")[0];
}

// UNIT_BOUNDARY_DESCRIPTION: runs a shell script as root on the agent's VM runner, as an operator with the pod would: the owner's claim is $HOME, and a machine's VMM is a `_boot-vm-owned` child of the runner. A script that may run for minutes takes a deadline, so a command a full disk wedged cannot hold the suite.
export function onRunnerHost(
  agentId: string,
  script: string,
  { timeoutMs }: { timeoutMs?: number } = {},
): string {
  const pod = runnerPod(agentId);
  if (!pod) throw new Error(`no VM runner hosts the machine of ${agentId}`);
  return kubectlWithin(
    timeoutMs,
    "-n",
    AGENT_NS,
    "exec",
    pod,
    "-c",
    "vm-runner",
    "--",
    "sh",
    "-c",
    script,
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the deaths of this machine's VMMs that the agent's own runner reported, in the order it reported them, each with the number the kernel gives a signal where the report names one — 9 is SIGKILL — and the pid where it names one. Two of the three channels name a cause and one does not, which is why a caller reads them and not a count: the start call's failure is the runner saying the boot died of that signal before the guest came up, the reaper's line is it saying so after, and the exit record is only the runner noticing a machine it believed up had gone, with no cause and no machine — a record that can equally belong to the runtime's own stop of a machine it could not grow, so a pid match against the killed process is the least such a record can carry, and no proof of the cause. A death the runner sees while the start call still runs fails that call, whose error names the signal; one after the call returns, the reaper names the signal, or the runner's stop of a machine that went away names the pid alone, in a line that names no machine: the pid is what ties that report to a machine, and a caller holding it to the process it killed is what keeps a death of another machine on the same runner out.
export function runnerKilledVmms(
  agentId: string,
): { signal: number | null; pid: number | null }[] {
  const logs = kubectlWithin(
    LOOKUP_TIMEOUT_MS,
    "-n",
    AGENT_NS,
    "logs",
    "-l",
    runnerSelector(agentId),
    "--tail=-1",
  );
  return logs
    .split("\n")
    .flatMap<{ signal: number | null; pid: number | null }>((line) => {
      try {
        const { fields } = JSON.parse(line) as {
          fields?: Record<string, unknown>;
        };
        if (!fields) return [];
        const mine = fields.machine === agentId;
        if (
          mine &&
          fields.message === "machine action failed" &&
          fields.op === "starting" &&
          typeof fields.error === "string"
        )
          return fields.error.includes("killed by SIGKILL")
            ? [{ signal: 9, pid: null }]
            : [];
        if (
          mine &&
          typeof fields.signal === "number" &&
          typeof fields.message === "string" &&
          fields.message.startsWith("vm runner: a machine's VMM was killed")
        )
          return [
            {
              signal: fields.signal,
              pid: typeof fields.pid === "number" ? fields.pid : null,
            },
          ];
        return typeof fields.pid === "number" &&
          typeof fields.message === "string" &&
          fields.message.startsWith("VM exited without shutdown acknowledgment")
          ? [{ signal: null, pid: fields.pid }]
          : [];
      } catch {
        return [];
      }
    });
}

// UNIT_BOUNDARY_DESCRIPTION: runs a shell script as root inside a vm agent's guest, through `vm-runner exec` on its owner's runner pod, and returns its output.
export function inGuest(
  agentId: string,
  script: string,
  { timeoutMs }: { timeoutMs?: number } = {},
): string {
  const pod = runnerPod(agentId);
  if (!pod) throw new Error(`no VM runner hosts the machine of ${agentId}`);
  return kubectlWithin(
    timeoutMs,
    "-n",
    AGENT_NS,
    "exec",
    pod,
    "-c",
    "vm-runner",
    "--",
    "/usr/local/libexec/vm-runner/vm-runner",
    "exec",
    agentId,
    "--",
    "sh",
    "-c",
    script,
  );
}

export async function deleteRunnerHost(agentId: string): Promise<void> {
  const selector = runnerSelector(agentId);
  const before = hostPods(selector).map((p) => p.uid);
  expect(
    before.length,
    `no pod hosts agent ${agentId} (selector ${selector})`,
  ).toBeGreaterThan(0);
  kubectl(
    "-n",
    AGENT_NS,
    "delete",
    "pod",
    "-l",
    selector,
    "--wait=true",
    "--timeout=180s",
  );
  await expect
    .poll(
      () => {
        try {
          return hostPods(selector).some(
            (p) => p.ready && !before.includes(p.uid),
          );
        } catch {
          return false;
        }
      },
      {
        timeout: 240_000,
        intervals: [3_000],
        message: `no replacement pod for agent ${agentId} became ready`,
      },
    )
    .toBe(true);
}
