import { err, ok, type Result } from "../../result.js";
import { createBackoff, type BackoffOptions } from "./backoff.js";
import type {
  CompatService,
  ConfigService,
  MalformedConfigError,
  MissingConfigError,
  ProbeError,
} from "../cli/index.js";
import { upgradeAdvice } from "../cli/infrastructure/npm-installer.js";
import { SERVER_ENV_VAR } from "../cli/index.js";
import { EXIT_BELOW_FLOOR, EXIT_RUNTIME_FAILURE } from "./exit-codes.js";
import { sleep } from "./poll.js";
import type { ErrorDescription } from "./trpc/print.js";
import type { TrpcClient } from "./trpc/trpc-client.js";

export type PreflightError =
  | MissingConfigError
  | MalformedConfigError
  | ProbeError
  | { kind: "below-floor"; localCli: string; serverMinClient: string };

export interface TrpcCommandDeps {
  compatService: CompatService;
  configService: ConfigService;
  buildTrpc: (host: string) => TrpcClient;
}

export interface ProbeRetry {
  onWait: (reason: string, delayMs: number) => void;
  backoff?: BackoffOptions;
}

export async function checkActiveHost(
  deps: { compatService: CompatService; configService: ConfigService },
  server: string | undefined,
  retry?: ProbeRetry,
): Promise<Result<string, PreflightError>> {
  const cfg = await deps.configService.getResolved({
    flag: server ? { server } : undefined,
  });
  if (!cfg.ok) return err(cfg.error);
  const host = cfg.value.server;

  const backoff =
    retry === undefined ? undefined : createBackoff(retry.backoff);
  for (;;) {
    const compat = await deps.compatService.check({ flag: { server: host } });
    if (compat.ok) {
      if (compat.value.kind === "below-floor") {
        return err({
          kind: "below-floor",
          localCli: compat.value.localCli,
          serverMinClient: compat.value.serverMinClient,
        });
      }
      if (compat.value.kind === "behind-current") {
        process.stderr.write(
          `warning: CLI ${compat.value.localCli} is behind the server's recommended CLI ${compat.value.serverRecommendedClient}; ${upgradeAdvice(compat.value.serverRecommendedClient)}\n`,
        );
      }
      return ok(host);
    }
    if (
      retry !== undefined &&
      backoff !== undefined &&
      transient(compat.error)
    ) {
      const delay = backoff.next();
      retry.onWait(compat.error.message, delay);
      await sleep(delay);
      continue;
    }
    return err(compat.error);
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The host a command talks to, after asking the
 * server which versions it accepts. A command that runs unattended asks with
 * `retry`: a worker is often started before its network is up, so an
 * unreachable server is waited out rather than exiting. Everything a wait cannot
 * change — a missing or malformed configuration, a server that answered with an
 * error, a version below the floor — ends the process as it does for every other
 * command, and the probe is asked once per attempt and never twice, so a drop
 * between two reads cannot end a service.
 */
export async function resolveActiveHost(
  deps: { compatService: CompatService; configService: ConfigService },
  server: string | undefined,
  retry?: ProbeRetry,
): Promise<string> {
  const res = await checkActiveHost(deps, server, retry);
  if (res.ok) return res.value;
  const { stderr, exitCode } = describePreflightError(res.error);
  process.stderr.write(stderr);
  process.exit(exitCode);
}

function transient(
  e: MissingConfigError | MalformedConfigError | ProbeError,
): e is ProbeError {
  return (
    e.kind === "probe-error" && (e.code === "network" || e.code === "timeout")
  );
}

export async function resolveHostFromConfig(
  deps: { configService: ConfigService },
  server: string | undefined,
): Promise<string> {
  const cfg = await deps.configService.getResolved({
    flag: server ? { server } : undefined,
  });
  if (!cfg.ok) {
    const { stderr, exitCode } = describePreflightError(cfg.error);
    process.stderr.write(stderr);
    process.exit(exitCode);
  }
  return cfg.value.server;
}

export function describePreflightError(e: PreflightError): ErrorDescription {
  switch (e.kind) {
    case "missing-config":
      return {
        stderr: `error: no server configured; run \`dam config set server <url>\` or set \`${SERVER_ENV_VAR}\`\n`,
        exitCode: EXIT_RUNTIME_FAILURE,
      };
    case "malformed-config":
      return {
        stderr: `error: ${e.reason}\n`,
        exitCode: EXIT_RUNTIME_FAILURE,
      };
    case "probe-error":
      return {
        stderr: `error: cannot reach server: ${e.message}\n`,
        exitCode: EXIT_RUNTIME_FAILURE,
      };
    case "below-floor":
      return {
        stderr: `error: CLI ${e.localCli} is below the server's minimum required version ${e.serverMinClient}; upgrade and retry\n`,
        exitCode: EXIT_BELOW_FLOOR,
      };
  }
}
