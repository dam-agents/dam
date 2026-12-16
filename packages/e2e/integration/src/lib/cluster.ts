import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

export const AGENT_NS = process.env.E2E_AGENT_NS ?? "platform-agents";
export const RELEASE_NS = process.env.E2E_RELEASE_NS ?? "default";
export const RELEASE = process.env.E2E_RELEASE_NAME ?? "platform";

const CHART_NAME = "platform";

const helmName = (name: string) => name.slice(0, 63).replace(/-$/, "");

const releaseFullname = (): string =>
  helmName(RELEASE.includes(CHART_NAME) ? RELEASE : `${RELEASE}-${CHART_NAME}`);

/* UNIT_BOUNDARY_DESCRIPTION: the name the chart gives one of the release's objects, `<fullname>-<component>` as its helpers do (helm/templates/_helpers.tpl), each cut to 63 characters with one trailing "-" trimmed. `platform.fullname` uses a release name that contains the chart's name as it is, and makes any other `<release>-platform`, so the default release `platform` gives `platform-postgres`, `platform-apiserver` and `platform-sentry`. */
export const releaseObject = (component: string): string =>
  helmName(`${releaseFullname()}-${component}`);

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

// UNIT_BOUNDARY_DESCRIPTION: a whole log read, which can be larger than the 1 MiB a buffered child process allows by default: the controller logs every reconcile at debug, and a tail of the run's log is several megabytes. A read that hits that limit throws ENOBUFS, which is a read that failed, not a log with no lines.
export function kubectlLarge(...args: string[]): string {
  return execFileSync("kubectl", ["--kubeconfig", kubeconfig(), ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

// UNIT_BOUNDARY_DESCRIPTION: one query of the platform's own Postgres, through psql in the release's Postgres pod, answered unaligned and without headers.
export function psql(query: string): string {
  return kubectl(
    "-n",
    RELEASE_NS,
    "exec",
    `${releaseObject("postgres")}-0`,
    "--",
    "psql",
    "-U",
    "platform",
    "-d",
    "platform",
    "-tAc",
    query,
  );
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
