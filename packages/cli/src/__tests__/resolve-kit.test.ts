// TEST_OVERVIEW: resolveKitOrExit resolves a GitHub repository URL through starterKits.inspect without calling starterKits.list, preserving the inspected kit's canonical link as its ref, and resolves catalog refs through starterKits.list with ambiguous bare IDs disambiguated identically.
import type { StarterKitView } from "api-server-api";
import { describe, expect, it, vi } from "vitest";
import { resolveKitOrExit } from "../modules/kit/commands/resolve-kit.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import { captureCommandOutput, commandOutput } from "./command-harness.js";

const HOST = "http://localhost:4444";

function makeKit(over: Partial<StarterKitView> = {}): StarterKitView {
  return {
    schemaVersion: "v1",
    id: "research",
    name: "Research desk",
    description: "A kit.",
    category: "research",
    egressRules: [],
    connections: [],
    channels: [],
    schedules: [],
    skills: [],
    env: [],
    startupItems: [],
    catalog: "builtin",
    version: "a".repeat(40),
    source: "https://github.com/acme/kits",
    skillsInKit: [],
    ...over,
  };
}

function makeTrpc(stubs: {
  list?: () => Promise<StarterKitView[]>;
  inspect?: (input: { url: string }) => Promise<StarterKitView>;
}) {
  const list = vi.fn(stubs.list ?? (async () => []));
  const inspect = vi.fn(
    stubs.inspect ??
      (async () => {
        throw new Error("inspect should not be called");
      }),
  );
  return {
    trpc: {
      starterKits: {
        list: { query: list },
        inspect: { query: inspect },
      },
    } as unknown as TrpcClient,
    list,
    inspect,
  };
}

describe("resolveKitOrExit", () => {
  captureCommandOutput();

  /** TEST_SCENARIO: a GitHub repository URL resolves via starterKits.inspect alone, so a failing or slow catalog list cannot block linked kits and the inspected kit's canonical link URL is returned as ref. */
  it("resolves a linked GitHub kit without calling starterKits.list and preserves canonical URL spelling", async () => {
    const linked = makeKit({
      id: "desk",
      catalog: "link",
      link: { url: "https://github.com/Acme/Desk" },
    });
    const { trpc, list, inspect } = makeTrpc({
      list: async () => {
        throw new Error("catalog list unavailable");
      },
      inspect: async () => linked,
    });

    const resolved = await resolveKitOrExit(
      trpc,
      "github.com/acme/desk.git/",
      HOST,
    );

    expect(resolved).toEqual({
      kit: linked,
      ref: "https://github.com/Acme/Desk",
    });
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(inspect).toHaveBeenCalledWith({
      url: "https://github.com/acme/desk",
    });
    expect(list).not.toHaveBeenCalled();
  });

  /** TEST_SCENARIO: a rejected repository inspection exits with the inspection error and never falls back to starterKits.list. */
  it.each([
    ["NOT_FOUND", 2],
    ["BAD_GATEWAY", 1],
  ] as const)(
    "refuses a failed linked inspection (%s -> exit %d) without calling starterKits.list",
    async (code, exitCode) => {
      const { trpc, list, inspect } = makeTrpc({
        list: async () => [makeKit()],
        inspect: async () => {
          throw Object.assign(new Error("no kit.yaml"), { data: { code } });
        },
      });

      await expect(
        resolveKitOrExit(trpc, "https://github.com/acme/desk", HOST),
      ).rejects.toThrow(`exit ${exitCode}`);

      expect(commandOutput.stderr).toContain(
        "error: no starter kit could be read from https://github.com/acme/desk: no kit.yaml",
      );
      expect(inspect).toHaveBeenCalledTimes(1);
      expect(list).not.toHaveBeenCalled();
    },
  );

  /** TEST_SCENARIO: a bare catalog id that exists in one catalog resolves via starterKits.list and prints as the bare id without calling inspect. */
  it("resolves a unique bare catalog id via starterKits.list", async () => {
    const research = makeKit({ id: "research", catalog: "builtin" });
    const { trpc, list, inspect } = makeTrpc({
      list: async () => [research],
    });

    const resolved = await resolveKitOrExit(trpc, "research", HOST);

    expect(resolved).toEqual({ kit: research, ref: "research" });
    expect(list).toHaveBeenCalledTimes(1);
    expect(inspect).not.toHaveBeenCalled();
  });

  /** TEST_SCENARIO: when two catalogs share a kit id, the bare id exits with the qualified choices and a qualified <catalog>/<id> resolves with the qualified ref. */
  it("disambiguates ambiguous bare catalog ids identically through starterKits.list", async () => {
    const builtinShared = makeKit({ id: "shared", catalog: "builtin" });
    const teamShared = makeKit({ id: "shared", catalog: "team" });
    const { trpc, list, inspect } = makeTrpc({
      list: async () => [builtinShared, teamShared],
    });

    await expect(resolveKitOrExit(trpc, "shared", HOST)).rejects.toThrow(
      "exit 2",
    );
    expect(commandOutput.stderr).toContain(
      "error: more than one catalog has a starter kit `shared`; name one of builtin/shared, team/shared",
    );

    const qualified = await resolveKitOrExit(trpc, "team/shared", HOST);
    expect(qualified).toEqual({ kit: teamShared, ref: "team/shared" });
    expect(list).toHaveBeenCalledTimes(2);
    expect(inspect).not.toHaveBeenCalled();
  });

  /** TEST_SCENARIO: an unknown catalog ref exits with code 2 naming the ref and pointing at dam kit list. */
  it("exits with code 2 and hints dam kit list for an unknown catalog id", async () => {
    const { trpc, list, inspect } = makeTrpc({
      list: async () => [makeKit({ id: "research", catalog: "builtin" })],
    });

    await expect(resolveKitOrExit(trpc, "missing", HOST)).rejects.toThrow(
      "exit 2",
    );
    expect(commandOutput.stderr).toContain(
      "error: no starter kit `missing` on this server\nhint: run `dam kit list` to see the starter kits",
    );
    expect(list).toHaveBeenCalledTimes(1);
    expect(inspect).not.toHaveBeenCalled();
  });
});
