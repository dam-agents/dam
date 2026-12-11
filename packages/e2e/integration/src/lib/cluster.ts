import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

export const AGENT_NS = process.env.E2E_AGENT_NS ?? "platform-agents";
export const RELEASE_NS = process.env.E2E_RELEASE_NS ?? "default";
export const RELEASE = process.env.E2E_RELEASE_NAME ?? "platform";

const CHART_NAME = "platform";

const helmName = (name: string) => name.slice(0, 63).replace(/-$/, "");

/* UNIT_BOUNDARY_DESCRIPTION: the chart's `platform.fullname` for the release (helm/templates/_helpers.tpl): a release name that contains the chart's name is used as it is, any other is `<release>-platform`, cut to 63 characters with one trailing "-" trimmed. The default release `platform` gives `platform`, so its Postgres pod is `platform-postgres-0`. */
const releaseFullname = (release: string = RELEASE): string =>
  helmName(release.includes(CHART_NAME) ? release : `${release}-${CHART_NAME}`);

export function kubeconfig(): string {
  if (process.env.KUBECONFIG) return process.env.KUBECONFIG;
  if (process.env.IS_SANDBOX) return "/etc/rancher/k3s/k3s.yaml";
  const limaHome = process.env.LIMA_HOME ?? join(homedir(), ".lima");
  const vm = process.env.LIMA_INSTANCE ?? "platform-k3s-test";
  return join(limaHome, vm, "copied-from-guest", "kubeconfig.yaml");
}

export function kubectl(...args: string[]): string {
  return kubectlWithin(undefined, ...args);
}

// UNIT_BOUNDARY_DESCRIPTION: how long a call that only reads which pod or which object a machine lives on may take. Every such call is synchronous, so one that hangs holds the whole suite, and a teardown that runs after a case failed runs with the cluster already unhealthy.
export const LOOKUP_TIMEOUT_MS = 30_000;

// UNIT_BOUNDARY_DESCRIPTION: the same call with a deadline, for a remote command that may run for minutes: without one the call blocks this process until the pod answers. A deadline kills the local kubectl, not the command it started in the pod.
export function kubectlWithin(
  timeoutMs: number | undefined,
  ...args: string[]
): string {
  return execFileSync("kubectl", ["--kubeconfig", kubeconfig(), ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
  }).trim();
}

export function kubectlOrEmpty(...args: string[]): string {
  try {
    return kubectl(...args);
  } catch {
    return "";
  }
}

export function podField(name: string, jsonpath: string): string {
  return kubectlOrEmpty(
    "-n",
    AGENT_NS,
    "get",
    "pod",
    name,
    "-o",
    `jsonpath={${jsonpath}}`,
  );
}

export function podIsReady(name: string): boolean {
  return (
    podField(name, '.status.conditions[?(@.type=="Ready")].status') === "True"
  );
}
