import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Writable } from "node:stream";
import { Command } from "commander";
import type { FileReadResult } from "agent-runtime-api";
import type { AgentService } from "../../agent/index.js";
import type { AgentView } from "../../agent/domain/agent-view.js";
import { exitOnAgentCallError } from "../../agent/commands/errors.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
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

export function buildFileGetCommand(deps: FileCommandDeps): Command {
  return new Command("get")
    .description("Fetch a single file from an Agent's workspace")
    .argument("<ref>", "Agent Ref — name or 'agent-…' ID")
    .argument("<remote-path>", "path inside the workspace, workspace-relative")
    .option(
      "-o, --output <local-path>",
      "write to this local path instead of `basename(remote-path)` in cwd; if the path is an existing directory, the file lands inside it as `basename(remote-path)`",
    )
    .option(
      "--stdout",
      "stream the file's bytes to stdout instead of writing to disk",
    )
    .option(
      "--overwrite",
      "allow overwriting an existing local file (ignored with --stdout)",
    )
    .option("--server <url>", "override the configured server URL")
    .action(
      async (
        ref: string,
        remotePath: string,
        opts: {
          server?: string;
          output?: string;
          stdout?: boolean;
          overwrite?: boolean;
        },
      ) => {
        const { host, svc, agent, trpc, transfer } = await openAgentFilesClient(
          deps,
          ref,
          opts.server,
        );

        let localPath: string | undefined;
        if (!opts.stdout) {
          const target = await resolveLocalTarget(
            opts.output ?? basename(remotePath),
            basename(remotePath),
          );
          if (!target.ok) {
            process.stderr.write(`error: ${target.error}\n`);
            process.exit(EXIT_INVALID_INPUT);
          }
          localPath = target.value;
          if ((await fileExists(localPath)) && !opts.overwrite) {
            process.stderr.write(
              `error: ${localPath} already exists; pass --overwrite to clobber\n`,
            );
            process.exit(EXIT_INVALID_INPUT);
          }
        }

        try {
          const sent = opts.stdout
            ? await transfer.download(remotePath, () => process.stdout)
            : await downloadTo(localPath as string, (sink) =>
                transfer.download(remotePath, sink),
              );
          if (sent) return process.exit(EXIT_SUCCESS);
        } catch (e) {
          if (isClosedPipe(e)) return process.exit(EXIT_SUCCESS);
          if (e instanceof TransferFailedError) {
            process.stderr.write(
              e.status === 404
                ? `error: not found: ${remotePath}\n`
                : `error: ${e.message}\n`,
            );
            return process.exit(EXIT_RUNTIME_FAILURE);
          }
          return exitOnAgentCallError(e, svc, agent, host);
        }

        let result: FileReadResult;
        try {
          result = await trpc.files.read.query({ path: remotePath });
        } catch (e) {
          await printTrpcReadError(e, remotePath, svc, agent, host);
          process.exit(EXIT_RUNTIME_FAILURE);
        }

        const bytes = result.binary
          ? Buffer.from(result.content, "base64")
          : Buffer.from(result.content, "utf8");

        if (opts.stdout) {
          return writeStdoutAndExit(bytes, EXIT_SUCCESS);
        }

        const target_ = localPath as string;
        await mkdir(dirname(target_), { recursive: true });
        await writeFile(target_, bytes);
        process.exit(EXIT_SUCCESS);
      },
    );
}

function isClosedPipe(e: unknown): boolean {
  return (e as NodeJS.ErrnoException | null)?.code === "EPIPE";
}

async function downloadTo(
  target: string,
  download: (sink: () => Writable) => Promise<boolean>,
): Promise<boolean> {
  const part = `${target}.${String(process.pid)}.part`;
  await mkdir(dirname(target), { recursive: true });
  try {
    const sent = await download(() => createWriteStream(part));
    if (sent) await rename(part, target);
    return sent;
  } finally {
    await rm(part, { force: true });
  }
}

interface OkResult<T> {
  ok: true;
  value: T;
}
interface ErrResult {
  ok: false;
  error: string;
}

async function resolveLocalTarget(
  userPath: string,
  remoteBasename: string,
): Promise<OkResult<string> | ErrResult> {
  const abs = resolve(userPath);
  try {
    const s = await stat(abs);
    if (s.isDirectory()) {
      if (!remoteBasename) {
        return {
          ok: false,
          error: `cannot infer a filename from the remote path; pass a full -o <local-path>`,
        };
      }
      return { ok: true, value: join(abs, remoteBasename) };
    }
  } catch {}
  return { ok: true, value: abs };
}

async function fileExists(path: string): Promise<boolean> {
  try {
    const s = await stat(path);
    return s.isFile();
  } catch {
    return false;
  }
}

async function printTrpcReadError(
  e: unknown,
  path: string,
  svc: AgentService,
  agent: AgentView,
  host: string,
): Promise<void> {
  const code = trpcErrorCode(e);
  if (code === "NOT_FOUND") {
    process.stderr.write(`error: not found: ${path}\n`);
    return;
  }
  if (code === "PAYLOAD_TOO_LARGE") {
    process.stderr.write(payloadTooLargeMessage(path, e));
    return;
  }
  return exitOnAgentCallError(e, svc, agent, host);
}
