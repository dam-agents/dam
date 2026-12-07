import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDam, spawnDam } from "./run-dam.js";

interface Fixture {
  url: string;
  setResponse: (res: { status?: number; body?: string | object }) => void;
  close: () => Promise<void>;
}

async function startFixture(): Promise<Fixture> {
  let response: { status: number; body: string } = {
    status: 200,
    body: JSON.stringify({ serverVersion: "1.0.0", minClientVersion: "0.0.0" }),
  };

  const server: Server = createServer((req, res) => {
    if (req.url !== "/api/version") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(response.status, { "Content-Type": "application/json" });
    res.end(response.body);
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  if (typeof addr !== "object" || addr === null) {
    throw new Error("fixture server failed to bind");
  }
  const url = `http://127.0.0.1:${addr.port}`;

  return {
    url,
    setResponse: ({ status = 200, body }) => {
      const serialized =
        typeof body === "string" ? body : JSON.stringify(body ?? {});
      response = { status, body: serialized };
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

describe("dam ping (integration)", () => {
  let home: string;
  let fixture: Fixture;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "dam-ping-"));
    fixture = await startFixture();
  });

  afterEach(async () => {
    await fixture.close();
    await rm(home, { recursive: true, force: true });
  });

  afterAll(async () => {});

  async function configureServer(url: string) {
    const dir = join(home, ".config", "dam");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "config.toml"), `server = "${url}"\n`);
  }

  it("Ok path: prints `ok — server <version>` and exits 0", async () => {
    fixture.setResponse({
      body: { serverVersion: "1.0.0", minClientVersion: "0.0.0" },
    });
    await configureServer(fixture.url);

    const r = await runDam(["ping"], {
      HOME: home,
      PATH: process.env.PATH ?? "",
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe("ok — server 1.0.0");
  });

  it("BehindCurrent: warning on stderr, ok on stdout, exit 0", async () => {
    fixture.setResponse({
      body: {
        serverVersion: "99.0.0",
        minClientVersion: "0.0.0",
        recommendedClientVersion: "99.0.0",
      },
    });
    await configureServer(fixture.url);

    const r = await runDam(["ping"], {
      HOME: home,
      PATH: process.env.PATH ?? "",
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("ok — server 99.0.0");
    expect(r.stderr).toMatch(
      /warning:.*behind the server's recommended CLI 99\.0\.0/,
    );
    expect(r.stderr).toContain("; run `dam update`");
    expect(r.stderr).not.toContain("npm install -g");
  });

  // TEST_SCENARIO: the server runs a release candidate and recommends it while npm's latest is still the older stable, so `dam update` can never reach the recommendation; the warning has to name the exact version to install instead, as `dam version` and the command preflight do.
  it("BehindCurrent on a prerelease recommendation: names the exact npm install", async () => {
    fixture.setResponse({
      body: {
        serverVersion: "99.0.0-rc1",
        minClientVersion: "0.0.0",
        recommendedClientVersion: "99.0.0-rc1",
      },
    });
    await configureServer(fixture.url);

    const r = await runDam(["ping"], {
      HOME: home,
      PATH: process.env.PATH ?? "",
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("ok — server 99.0.0-rc1");
    expect(r.stderr).toContain(
      "behind the server's recommended CLI 99.0.0-rc1",
    );
    expect(r.stderr).toContain("npm install -g @dam-agents/cli@99.0.0-rc1");
    expect(r.stderr).not.toContain("; run `dam update`");
  });

  it("BelowFloor: error on stderr, non-zero exit, no stdout", async () => {
    fixture.setResponse({
      body: { serverVersion: "1.0.0", minClientVersion: "99.0.0" },
    });
    await configureServer(fixture.url);

    const r = await spawnDam(["ping"], {
      HOME: home,
      PATH: process.env.PATH ?? "",
    });
    expect(r.exitCode).toBe(3);
    expect(r.stderr).toContain(
      "below the server's minimum required version 99.0.0",
    );
    expect(r.stdout).not.toContain("ok");
  });

  it("missing config: setup hint on stderr, non-zero exit", async () => {
    const r = await runDam(["ping"], {
      HOME: home,
      PATH: process.env.PATH ?? "",
    });
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("no server configured");
    expect(r.stderr).toContain("dam config set server");
    expect(r.stderr).toContain("DAM_SERVER");
  });

  it("unreachable server: network error on stderr, non-zero exit", async () => {
    await configureServer("http://127.0.0.1:1");

    const r = await runDam(["ping"], {
      HOME: home,
      PATH: process.env.PATH ?? "",
    });
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toMatch(/cannot reach server|server did not respond/);
  });

  it("--server flag overrides configured server", async () => {
    fixture.setResponse({
      body: { serverVersion: "1.0.0", minClientVersion: "0.0.0" },
    });
    await configureServer("http://127.0.0.1:1");

    const r = await runDam(["ping", "--server", fixture.url], {
      HOME: home,
      PATH: process.env.PATH ?? "",
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe("ok — server 1.0.0");
  });

  // TEST_SCENARIO: safe v-prefixed and +build semver strings work end-to-end through /api/version into ping and below-floor exits, while injected payloads are rejected at the probe.
  it("accepts safe +build serverVersion on ping", async () => {
    fixture.setResponse({
      body: { serverVersion: "1.0.0+build.7", minClientVersion: "0.0.0" },
    });
    await configureServer(fixture.url);

    const r = await runDam(["ping"], {
      HOME: home,
      PATH: process.env.PATH ?? "",
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe("ok — server 1.0.0+build.7");
  });

  it.each(["v99.0.0", "99.0.0+build.7"])(
    "exits 3 (below-floor) when minClientVersion is %s",
    async (minClientVersion) => {
      fixture.setResponse({
        body: { serverVersion: "1.0.0", minClientVersion },
      });
      await configureServer(fixture.url);

      const r = await spawnDam(["ping"], {
        HOME: home,
        PATH: process.env.PATH ?? "",
      });
      expect(r.exitCode).toBe(3);
      expect(r.stderr).toContain(
        `below the server's minimum required version ${minClientVersion}`,
      );
    },
  );

  it.each(["99.0.0+$(id)", "99.0.0-rc.1;id"])(
    "rejects injected recommendedClientVersion %s at the probe",
    async (recommendedClientVersion) => {
      fixture.setResponse({
        body: { serverVersion: "1.0.0", recommendedClientVersion },
      });
      await configureServer(fixture.url);

      const r = await runDam(["ping"], {
        HOME: home,
        PATH: process.env.PATH ?? "",
      });
      expect(r.exitCode).not.toBe(0);
      expect(r.stderr).not.toContain("npm install");
      expect(r.stderr).not.toContain(recommendedClientVersion);
    },
  );
});
