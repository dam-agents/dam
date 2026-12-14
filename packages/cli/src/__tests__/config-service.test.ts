import { describe, expect, it, vi } from "vitest";
import { ok } from "../result.js";
import { createConfigService } from "../modules/cli/services/config-service.js";

describe("ConfigService", () => {
  it("getResolved reads env using SERVER_ENV_VAR", async () => {
    const svc = createConfigService({
      store: { read: async () => ok({}), write: vi.fn() },
      envReader: {
        get: (name) => (name === "DAM_SERVER" ? "https://env" : undefined),
      },
    });

    const r = await svc.getResolved({});
    expect(r).toEqual({ ok: true, value: { server: "https://env" } });
  });

  it("set with an invalid value returns InvalidValueError without touching the store", async () => {
    const write = vi.fn();
    const svc = createConfigService({
      store: { read: async () => ok({}), write },
      envReader: { get: () => undefined },
    });

    const r = await svc.set("server", "not-a-url");
    expect(r).toMatchObject({
      ok: false,
      error: { kind: "invalid-value", key: "server", input: "not-a-url" },
    });
    expect(write).not.toHaveBeenCalled();
  });
});
