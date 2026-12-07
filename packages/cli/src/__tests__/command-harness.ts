import { afterEach, beforeEach, expect, vi } from "vitest";
import { EXIT_SUCCESS } from "../modules/shared/exit-codes.js";

export const ok = <T>(value: T) => ({ ok: true as const, value });

export function okPreflightDeps() {
  return {
    compatService: {
      check: async () =>
        ok({
          kind: "ok" as const,
          localCli: "1.0.0",
          serverVersion: "1.0.0",
          serverMinClient: undefined,
          serverRecommendedClient: undefined,
        }),
    },
    configService: {
      getResolved: async () => ok({ server: "http://localhost:4444" }),
      set: vi.fn(),
    },
  };
}

export const commandOutput = { stdout: "", stderr: "" };

export async function runCommand(
  command: { parseAsync: (a: string[], o: { from: "user" }) => unknown },
  args: string[],
  code = EXIT_SUCCESS,
): Promise<string> {
  commandOutput.stdout = "";
  commandOutput.stderr = "";
  await expect(command.parseAsync(args, { from: "user" })).rejects.toThrow(
    new RegExp(`^exit ${code}$`),
  );
  return commandOutput.stdout;
}

export function captureCommandOutput(): void {
  beforeEach(() => {
    commandOutput.stdout = "";
    commandOutput.stderr = "";
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    vi.spyOn(process.stdout, "write").mockImplementation(
      (chunk: unknown, done?: unknown) => {
        commandOutput.stdout += String(chunk);
        if (typeof done === "function") (done as () => void)();
        return true;
      },
    );
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      commandOutput.stderr += String(chunk);
      return true;
    });
  });

  afterEach(() => vi.restoreAllMocks());
}
