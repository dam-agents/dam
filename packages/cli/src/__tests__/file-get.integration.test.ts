// TEST_OVERVIEW: `dam file get --stdout` hands every byte of the file to a pipe before the CLI exits, so a piped copy is never cut short at the pipe buffer.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type FakeApiServer,
  makeAgent,
  startFakeApiServer,
} from "./fake-api-server.js";
import { BIN_PATH } from "./run-dam.js";

describe("dam file get --stdout (integration)", () => {
  const file = randomBytes(3_000_000);
  let home: string;
  let fixture: FakeApiServer | undefined;
  let host: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "dam-file-get-"));
    fixture = await startFakeApiServer({
      agents: { get: async () => makeAgent() },
      runtime: {
        agentId: "agent-0000000000000001",
        ctx: {
          files: {
            readFileSafe: async (path: string) => ({
              ok: true,
              value: {
                path,
                content: file.toString("base64"),
                binary: true,
                mimeType: "application/octet-stream",
                mtimeMs: 0,
              },
            }),
          },
        },
      },
    });
    host = fixture.url;
  });

  afterEach(async () => {
    try {
      await fixture?.close();
    } finally {
      fixture = undefined;
      if (home) await rm(home, { recursive: true, force: true });
    }
  });

  function getToStdout() {
    return spawn(
      process.execPath,
      [
        BIN_PATH,
        "file",
        "get",
        "agent-0000000000000001",
        "big.bin",
        "--stdout",
        "--server",
        host,
      ],
      {
        env: {
          HOME: home,
          XDG_CONFIG_HOME: home,
          XDG_STATE_HOME: home,
          DAM_TOKEN: "test-token",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  }

  it("writes a file larger than the pipe buffer to a pipe in full", async () => {
    const child = getToStdout();
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const exitCode = await new Promise<number | null>((done) =>
      child.on("close", done),
    );

    expect(exitCode, stderr).toBe(0);
    const received = Buffer.concat(chunks);
    expect(received.length).toBe(file.length);
    expect(received.equals(file)).toBe(true);
  });

  // TEST_SCENARIO: A reader that closes the pipe early, like `| head -c 10`, ends the CLI with exit 0 and no stack trace.
  it("exits cleanly when the reader closes the pipe early", async () => {
    const child = getToStdout();
    let stderr = "";
    child.stdout.once("data", () => child.stdout.destroy());
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const exitCode = await new Promise<number | null>((done) =>
      child.on("close", done),
    );

    expect(exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
  });
});
