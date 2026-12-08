import {
  type ConnectionView,
  type CredentialCheck,
  type GitHubAppInstallationProbe,
  type GitHubUserTokenProbe,
  connectionNameSchema,
} from "api-server-api";
import type { Result } from "../../../result.js";
import type { AuthRequiredError, TransportError } from "../../shared/errors.js";
import { EXIT_INVALID_INPUT } from "../../shared/exit-codes.js";
import { credentialCheckWarning } from "../domain/credential-check.js";
import { grantHint, parentLabel } from "../domain/github-parent.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import { reachLines } from "../domain/github-scope.js";

type AccountRef = Pick<ConnectionView, "id" | "name" | "authKind">;

export function readBackFailure(
  read: Result<ConnectionView | null, TransportError | AuthRequiredError>,
): string | undefined {
  if (!read.ok) return read.error.reason;
  return read.value ? undefined : "it was not found";
}

export function readBackWarning(
  name: string,
  reason: string,
  after: "creating" | "changing",
): string {
  return (
    `warning: couldn't read ${name} back after ${after} it (${reason}), so this shows what was sent; ` +
    "check it with `dam connection list`\n"
  );
}

export function validateName(name: string): void {
  const nameCheck = connectionNameSchema.safeParse(name);
  if (!nameCheck.success) {
    const msg = nameCheck.error.issues[0]?.message ?? "invalid name";
    process.stderr.write(`error: ${msg}\n`);
    process.exit(EXIT_INVALID_INPUT);
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: reports a GitHub sign-in or App installation that was just connected: who it acts as, what it reaches, and how an Agent gets it. Connecting an account gives it to no Agent. `granted` is set when an Agent asked for the account: true says that Agent now holds it with the scope it asked for, false that it was saved and the Agent was given nothing. */
export async function emitAccount(args: {
  trpc: TrpcClient;
  json: boolean;
  verb: "Created" | "Connected";
  account: AccountRef;
  check?: CredentialCheck;
  authUrl?: string;
  presetsApplied?: string[];
  readBackFailure?: string;
  granted?: boolean;
}): Promise<void> {
  const { account } = args;
  if (args.readBackFailure) {
    process.stderr.write(
      readBackWarning(account.name, args.readBackFailure, "creating"),
    );
  }
  const probed: Result<
    GitHubUserTokenProbe | GitHubAppInstallationProbe,
    TransportError | AuthRequiredError
  > =
    account.authKind === "github-app"
      ? await trpcCall(() =>
          args.trpc.connections.probeGitHubAppInstallationForConnection.mutate({
            connectionId: account.id,
          }),
        )
      : await trpcCall(() =>
          args.trpc.connections.probeGitHubUserTokenForConnection.mutate({
            connectionId: account.id,
          }),
        );
  const available = probed.ok ? probed.value : undefined;
  if (args.json) {
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        id: account.id,
        name: account.name,
        status: "active",
        authKind: account.authKind,
        isParent: true,
        ...(args.authUrl ? { authUrl: args.authUrl } : {}),
        ...(args.presetsApplied && args.presetsApplied.length > 0
          ? { presetsApplied: args.presetsApplied }
          : {}),
        ...(available ? { available } : {}),
        ...(args.check ? { check: args.check } : {}),
        ...(args.granted !== undefined ? { granted: args.granted } : {}),
      })}\n`,
    );
    return;
  }
  process.stdout.write(
    `✓ ${args.verb} the ${parentLabel(account)} ${account.name} (${account.id})` +
      (args.check?.account ? ` as ${args.check.account}` : "") +
      "\n" +
      (available ? `\nIt reaches:\n${reachLines(available).join("\n")}\n` : ""),
  );
  if (!probed.ok) {
    process.stderr.write(
      `note: couldn't read what it reaches: ${probed.error.reason}\n`,
    );
  }
  process.stderr.write(
    args.granted === true
      ? "\nThe agent that asked for it holds it now, with the scope it asked for.\n"
      : (args.granted === false
          ? "\nThe agent that asked for it was given nothing. Its owner gives it to an agent,\nand says what that agent reaches:\n"
          : "\nNo agent holds it yet. Give it to an agent, and say what that agent reaches:\n") +
          grantHint(account),
  );
  const warning = credentialCheckWarning(account.name, args.check);
  if (warning) process.stderr.write(warning);
}
