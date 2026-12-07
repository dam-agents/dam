import type {
  ConnectionAuthKind,
  ConnectionRequestSecretInput,
  ConnectionView,
  CredentialCheck,
} from "api-server-api";
import type { BrowserOpener } from "../../auth/index.js";
import { EXIT_RUNTIME_FAILURE } from "../../shared/exit-codes.js";
import { pollUntil, sleep } from "../../shared/poll.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";

const POLL_INTERVAL_MS = 2000;

export const PAGE_SECRET_FIELDS: Partial<
  Record<ConnectionAuthKind, readonly string[]>
> = {
  header: ["value"],
  "client-credentials": ["clientSecret"],
  "github-app": ["privateKey"],
  sigv4: ["accessKeyId", "secretAccessKey"],
};

export interface SecretPageResult {
  connectionId: string;
  check?: CredentialCheck;
  /* UNIT_BOUNDARY_DESCRIPTION: set when an Agent asked: whether that Agent was given the Connection the secret was saved for. */
  granted?: boolean;
}

export async function enterSecretOnPage(args: {
  trpc: TrpcClient;
  host: string;
  browserOpener: BrowserOpener;
  input: ConnectionRequestSecretInput;
  noBrowser: boolean;
  timeoutSeconds: number;
}): Promise<SecretPageResult> {
  const { trpc, host } = args;
  const ticketRes = await trpcCall(() =>
    trpc.connections.requestSecret.mutate(args.input),
  );
  exitOnServiceError(ticketRes, host);
  const { requestId, url } = ticketRes.value;

  await openUrlOrPrint({
    url,
    browserOpener: args.browserOpener,
    noBrowser: args.noBrowser,
    openPrompt: "Open this link to enter the secret",
    openedNotice: "Opened a page to enter the secret",
  });
  process.stderr.write(
    "Waiting for the secret… (sign in as the same user; the link works once)\n",
  );

  const deadline = Date.now() + args.timeoutSeconds * 1000;
  while (true) {
    const res = await trpcCall(() =>
      trpc.connections.secretRequestStatus.query({ requestId }),
    );
    exitOnServiceError(res, host);
    const state = res.value;
    switch (state.status) {
      case "saved":
        if (state.connectionId) {
          return {
            connectionId: state.connectionId,
            ...(state.check ? { check: state.check } : {}),
            ...(state.granted !== undefined ? { granted: state.granted } : {}),
          };
        }
        break;
      case "cancelled":
        process.stderr.write(
          "error: the secret was not entered — the page was cancelled\n",
        );
        process.exit(EXIT_RUNTIME_FAILURE);
      case "expired":
        process.stderr.write(
          "error: the link expired before the secret was entered — run the command again\n",
        );
        process.exit(EXIT_RUNTIME_FAILURE);
      case "pending":
        break;
    }
    if (Date.now() + POLL_INTERVAL_MS >= deadline) {
      process.stderr.write(
        `error: no secret was entered within ${args.timeoutSeconds}s; ` +
          "the link may still work — check `dam connection list`\n",
      );
      process.exit(EXIT_RUNTIME_FAILURE);
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

export async function openUrlOrPrint(args: {
  url: string;
  browserOpener: BrowserOpener;
  noBrowser: boolean;
  openPrompt: string;
  openedNotice?: string;
}): Promise<void> {
  if (args.noBrowser) {
    process.stderr.write(`${args.openPrompt}:\n  ${args.url}\n`);
    return;
  }
  const opened = await args.browserOpener.open(args.url);
  if (opened.ok) {
    if (args.openedNotice) {
      process.stderr.write(`${args.openedNotice}:\n  ${args.url}\n`);
    }
    return;
  }
  process.stderr.write(
    `Couldn't open a browser. ${args.openPrompt}:\n  ${args.url}\n`,
  );
}

export async function authorizeConnectionOAuth(args: {
  trpc: TrpcClient;
  host: string;
  connectionId: string;
  browserOpener: BrowserOpener;
  noBrowser: boolean;
  timeoutSeconds: number;
  until: (connection: ConnectionView) => boolean;
  actionLabel: string;
}): Promise<string> {
  const started = await trpcCall(() =>
    args.trpc.connections.startOAuth.mutate({
      connectionId: args.connectionId,
    }),
  );
  exitOnServiceError(started, args.host);
  const { authUrl } = started.value;

  await openUrlOrPrint({
    url: authUrl,
    browserOpener: args.browserOpener,
    noBrowser: args.noBrowser,
    openPrompt: "Open this URL to authorize",
  });
  process.stderr.write("Waiting for authorization…\n");

  const done = await pollUntil(
    () =>
      trpcCall(() =>
        args.trpc.connections.get.query({ id: args.connectionId }),
      ),
    {
      timeoutSeconds: args.timeoutSeconds,
      intervalMs: POLL_INTERVAL_MS,
      until: (res) => (res.ok && res.value ? args.until(res.value) : false),
    },
  );
  if (!done) {
    process.stderr.write(
      `error: couldn't confirm the ${args.actionLabel} finished within ${args.timeoutSeconds}s; ` +
        "it may still complete — check `dam connection list`\n",
    );
    process.exit(EXIT_RUNTIME_FAILURE);
  }
  return authUrl;
}
