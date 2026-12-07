import { type FileHandle, open } from "node:fs/promises";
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

export function buildFilePutCommand(deps: FileCommandDeps): Command {
  return new Command("put")
    .description("Upload a single local file into an Agent's workspace")
    .argument("<ref>", "Agent Ref — name or 'agent-…' ID")
    .argument("<local-path>", "path to a local file to upload")
    .argument(
      "<remote-path>",
      "destination path inside the workspace, workspace-relative",
    )
    .option("--overwrite", "allow overwriting an existing remote file")
    .option("--server <url>", "override the configured server URL")
    .action(
      async (
        ref: string,
        localPath: string,
        remotePath: string,
        opts: { server?: string; overwrite?: boolean },
      ) => {
        const { host, svc, agent, trpc } = await openAgentFilesClient(
          deps,
          ref,
          opts.server,
        );

        const absLocal = resolve(localPath);
        let fh: FileHandle;
        try {
          fh = await open(absLocal, "r");
        } catch (e) {
          process.stderr.write(
            `error: cannot read ${absLocal}: ${(e as Error).message}\n`,
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        let buf: Buffer;
        try {
          const stats = await fh.stat();
          if (stats.isDirectory()) {
            await fh.close();
            process.stderr.write(
              `error: ${absLocal} is a directory; \`dam file put\` uploads a single file. Use \`dam import\` for directories.\n`,
            );
            process.exit(EXIT_INVALID_INPUT);
          }
          buf = await fh.readFile();
        } catch (e) {
          await fh.close();
          process.stderr.write(
            `error: cannot read ${absLocal}: ${(e as Error).message}\n`,
          );
          process.exit(EXIT_RUNTIME_FAILURE);
        } finally {
          await fh.close();
        }

        const contentBase64 = buf.toString("base64");

        try {
          await trpc.files.upload.mutate({
            path: remotePath,
            contentBase64,
            overwrite: !!opts.overwrite,
          });
        } catch (e) {
          await printTrpcUploadError(e, remotePath, svc, agent, host);
          process.exit(EXIT_RUNTIME_FAILURE);
        }

        process.stdout.write(
          `Uploaded ${buf.length} bytes to ${remotePath} on ${agent.name}.\n`,
        );
        process.exit(EXIT_SUCCESS);
      },
    );
}

async function printTrpcUploadError(
  e: unknown,
  remotePath: string,
  svc: AgentService,
  agent: AgentView,
  host: string,
): Promise<void> {
  const code = trpcErrorCode(e);
  if (code === "CONFLICT") {
    process.stderr.write(
      `error: ${remotePath} already exists on the agent; pass --overwrite to clobber\n`,
    );
    return;
  }
  if (code === "FORBIDDEN") {
    process.stderr.write(`error: forbidden path: ${remotePath}\n`);
    return;
  }
  if (code === "PAYLOAD_TOO_LARGE") {
    process.stderr.write(
      payloadTooLargeMessage(
        remotePath,
        e,
        " (use `dam import` for bulk transfer)",
      ),
    );
    return;
  }
  return exitOnAgentCallError(e, svc, agent, host);
}
