import { openAsBlob } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { Command } from "commander";
import type { AgentService } from "../../agent/index.js";
import type { AgentView } from "../../agent/domain/agent-view.js";
import { exitOnAgentCallError } from "../../agent/commands/errors.js";
import { trpcErrorCode } from "../../shared/trpc/classify.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";
import {
  openAgentFilesClient,
  payloadTooLargeMessage,
  type FileCommandDeps,
} from "./shared.js";
import { TransferFailedError } from "../infrastructure/transfer.js";

export function buildFilePutCommand(deps: FileCommandDeps): Command {
  return new Command("put")
    .description("Upload a single local file into an Agent's workspace")
    .argument("<ref>", "Agent Ref — name or 'agent-…' ID")
    .argument("<local-path>", "path to a local file to upload")
    .argument(
      "<remote-path>",
      "destination path, relative to the agent's home folder; its work folder is work/",
    )
    .option("--overwrite", "allow overwriting an existing remote file")
    .option("--server <url>", "override the configured server URL")
    .addHelpText(
      "after",
      "\nAn agent and an App's start command run in work/, so put a file they should find there under work/.\n" +
        "\nExamples:\n" +
        "  dam file put my-app ./index.html work/index.html\n",
    )
    .action(
      async (
        ref: string,
        localPath: string,
        remotePath: string,
        opts: { server?: string; overwrite?: boolean },
      ) => {
        const { host, svc, agent, trpc, transfer } = await openAgentFilesClient(
          deps,
          ref,
          opts.server,
        );

        const absLocal = resolve(localPath);
        let blob: Blob;
        try {
          if ((await stat(absLocal)).isDirectory()) {
            process.stderr.write(
              `error: ${absLocal} is a directory; \`dam file put\` uploads a single file. Use \`dam import\` for directories.\n`,
            );
            return process.exit(EXIT_INVALID_INPUT);
          }
          blob = await openAsBlob(absLocal);
        } catch (e) {
          process.stderr.write(
            `error: cannot read ${absLocal}: ${(e as Error).message}\n`,
          );
          return process.exit(EXIT_INVALID_INPUT);
        }

        const overwrite = opts.overwrite === true;
        try {
          const sent = await transfer.upload(remotePath, blob, overwrite);
          if (!sent)
            await trpc.files.upload.mutate({
              path: remotePath,
              contentBase64: await readFile(absLocal, "base64"),
              overwrite,
            });
        } catch (e) {
          await printUploadError(e, remotePath, svc, agent, host);
          process.exit(EXIT_RUNTIME_FAILURE);
        }

        process.stdout.write(
          `Uploaded ${blob.size} bytes to ${remotePath} on ${agent.name}.\n`,
        );
        process.exit(EXIT_SUCCESS);
      },
    );
}

async function printUploadError(
  e: unknown,
  remotePath: string,
  svc: AgentService,
  agent: AgentView,
  host: string,
): Promise<void> {
  const code = trpcErrorCode(e);
  const status = e instanceof TransferFailedError ? e.status : undefined;
  if (code === "CONFLICT" || status === 409) {
    process.stderr.write(
      `error: ${remotePath} already exists on the agent; pass --overwrite to clobber\n`,
    );
    return;
  }
  if (code === "FORBIDDEN" || status === 403) {
    process.stderr.write(`error: forbidden path: ${remotePath}\n`);
    return;
  }
  if (code === "PAYLOAD_TOO_LARGE") {
    process.stderr.write(payloadTooLargeMessage(remotePath, e));
    return;
  }
  if (e instanceof TransferFailedError) {
    process.stderr.write(`error: ${e.message}\n`);
    return;
  }
  return exitOnAgentCallError(e, svc, agent, host);
}
