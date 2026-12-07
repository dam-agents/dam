import { TRPCClientError } from "@trpc/client";
import { describe, expect, it, vi } from "vitest";
import { buildRevokeCommand } from "../modules/egress/commands/revoke.js";
import { createEgressService } from "../modules/egress/services/egress-service.js";
import {
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../modules/shared/exit-codes.js";
import {
  captureCommandOutput,
  commandOutput,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

/**
 * TEST_OVERVIEW: `dam network revoke` looks up a rule with `egressRules.get`
 * before revoking so it can warn when removing the rule restarts the agent's
 * network gateway. A missing procedure on `egressRules.get` also arrives as
 * tRPC `NOT_FOUND`, so the service must tell it apart from a real missing rule:
 * a missing procedure fails closed without calling `revoke`, while a real
 * missing rule keeps `revoke` idempotent.
 */

captureCommandOutput();

function notFoundError(message: string): Error {
  return TRPCClientError.from({
    error: {
      code: -32004,
      message,
      data: { code: "NOT_FOUND" },
    },
  } as never);
}

describe("egress revoke fail-closed lookup", () => {
  /**
   * TEST_SCENARIO: An older server has no `egressRules.get` procedure and
   * answers tRPC `NOT_FOUND`. Treating that as a missing rule would skip the
   * gateway-restart check and delete the rule without `--yes`, so `get` reports
   * a transport error and `revoke` fails closed without mutating.
   */
  it("fails closed without calling revoke when egressRules.get is missing on the server", async () => {
    const revoke = vi.fn(async () => {});
    const trpc = {
      egressRules: {
        get: {
          query: async () => {
            throw notFoundError('No procedure found on path "egressRules.get"');
          },
        },
        revoke: { mutate: revoke },
      },
    };
    const svc = createEgressService({ trpc: trpc as never });

    const lookup = await svc.get("rule-1");
    expect(lookup.ok).toBe(false);
    if (!lookup.ok) expect(lookup.error.kind).toBe("transport");

    const cmd = buildRevokeCommand({
      ...okPreflightDeps(),
      createEgressService: () => svc,
    });
    await runCommand(cmd, ["rule-1"], EXIT_RUNTIME_FAILURE);

    expect(revoke).not.toHaveBeenCalled();
    expect(commandOutput.stderr).toContain("egressRules.get");
  });

  /**
   * TEST_SCENARIO: A genuine missing rule answers `NOT_FOUND` with
   * "egress rule not found". `dam network revoke` is idempotent for unknown
   * IDs, so it classifies the lookup as `rule-not-found` and proceeds to revoke
   * with exit 0.
   */
  it("keeps revoke idempotent when egressRules.get reports the rule is not found", async () => {
    const revoke = vi.fn(async () => {});
    const trpc = {
      egressRules: {
        get: {
          query: async () => {
            throw notFoundError("egress rule not found");
          },
        },
        revoke: { mutate: revoke },
      },
    };
    const svc = createEgressService({ trpc: trpc as never });

    const cmd = buildRevokeCommand({
      ...okPreflightDeps(),
      createEgressService: () => svc,
    });
    const stdout = await runCommand(cmd, ["rule-1"], EXIT_SUCCESS);

    expect(revoke).toHaveBeenCalledWith({ id: "rule-1" });
    expect(stdout).toContain("Revoked rule rule-1");
  });
});
