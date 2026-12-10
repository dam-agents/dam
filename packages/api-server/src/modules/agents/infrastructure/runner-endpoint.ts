import { request } from "node:https";
import type { K8sClient } from "./k8s.js";
import { LABEL_OWNER } from "./labels.js";

// UNIT_BOUNDARY_DESCRIPTION: the controller writes one Secret per runner holding the runner's URL, the CA its serving certificate chains to, a usage capability, which the runner accepts on its usage read alone, and a ticket key, which signs link tickets and opens the runner's link routes alone. It marks the Secret with this label beside the owner's. The api-server reads that Secret rather than the runner's token or TLS Secret, so it can never create, change or delete a machine, nor hold the runner's key.
const RUNNER_SECRET_LABEL = "agent-platform.ai/vm-runner-usage";

const REQUEST_TIMEOUT_MS = 2_000;

// UNIT_BOUNDARY_DESCRIPTION: how the api-server reaches one runner, as its Secret states it. A field the Secret does not hold reads as empty, and each caller refuses to work without the ones it needs: a Secret an older controller wrote holds no ticket key.
export interface RunnerEndpoint {
  url: string;
  ca: string;
  usageCapability: string;
  ticketKey: string;
}

type RunnerSecret = Awaited<ReturnType<K8sClient["listSecrets"]>>[number];

function endpointOf(secret: RunnerSecret): RunnerEndpoint {
  const field = (key: string) => {
    const value = secret.data?.[key];
    return value ? Buffer.from(value, "base64").toString("utf8") : "";
  };
  return {
    url: field("url"),
    ca: field("ca.crt"),
    usageCapability: field("capability"),
    ticketKey: field("ticketKey"),
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the runner an owner's machines run on, or null when the owner has none yet. An owner's runner pod has a Secret of its own. A runner outside the cluster, on a laptop, serves every owner, so its one Secret names nobody and stands in for any owner without one.
export async function runnerEndpointOf(
  k8s: K8sClient,
  owner: string,
): Promise<RunnerEndpoint | null> {
  const own = await k8s.listSecrets(
    `${RUNNER_SECRET_LABEL}=true,${LABEL_OWNER}=${owner}`,
  );
  const [secret] = own.length
    ? own
    : await k8s.listSecrets(`${RUNNER_SECRET_LABEL}=true,!${LABEL_OWNER}`);
  return secret ? endpointOf(secret) : null;
}

// UNIT_BOUNDARY_DESCRIPTION: every runner the controller wrote a Secret for, each with the owner it serves, or null for a runner outside the cluster, which serves every owner.
export async function listRunnerEndpoints(
  k8s: K8sClient,
): Promise<{ owner: string | null; endpoint: RunnerEndpoint }[]> {
  const secrets = await k8s.listSecrets(`${RUNNER_SECRET_LABEL}=true`);
  return secrets.map((secret) => ({
    owner: secret.metadata?.labels?.[LABEL_OWNER] ?? null,
    endpoint: endpointOf(secret),
  }));
}

// UNIT_BOUNDARY_DESCRIPTION: one call to a runner over TLS checked against the CA its Secret names, with the bearer the route asks for. Only a 200 is an answer; anything else, a timeout included, is an error the caller decides about.
export function callRunner(
  endpoint: Pick<RunnerEndpoint, "url" | "ca">,
  call: { method: "GET" | "POST"; path: string; bearer: string; body?: string },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request(
      `${endpoint.url}${call.path}`,
      {
        method: call.method,
        ca: endpoint.ca,
        headers: {
          authorization: `Bearer ${call.bearer}`,
          ...(call.body !== undefined && {
            "content-type": "application/json",
          }),
        },
        timeout: REQUEST_TIMEOUT_MS,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          res.statusCode === 200
            ? resolve(Buffer.concat(chunks).toString("utf8"))
            : reject(
                new Error(
                  `runner ${call.method} ${call.path} answered ${String(res.statusCode)}`,
                ),
              ),
        );
        res.on("error", reject);
      },
    );
    req.on("timeout", () =>
      req.destroy(new Error(`runner ${call.method} ${call.path} timed out`)),
    );
    req.on("error", reject);
    req.end(call.body);
  });
}
