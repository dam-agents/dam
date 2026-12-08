import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyFiles,
  type FileDesired,
  type FileOpsContext,
} from "../../modules/runtime-channel/infrastructure/file-ops.js";

describe("file-ops key-targeted merge", () => {
  let home: string;
  let target: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "file-ops-"));
    target = join(home, "config.json");
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const frag = (over: Partial<FileDesired>): FileDesired => ({
    format: "json",
    mergeMode: "key-targeted",
    content: undefined,
    ...over,
  });
  const apply = (fragments: FileDesired[]) =>
    applyFiles(new Map([[target, fragments]]), {
      agentHome: home,
      log: () => {},
    });
  const read = () =>
    JSON.parse(readFileSync(target, "utf8")) as Record<string, unknown>;

  it("default rewrite-aside moves an unparseable file to a sidecar and rewrites", async () => {
    writeFileSync(target, "{ not json");
    await apply([frag({ keyPath: "a", content: 1 })]);
    expect(read()).toEqual({ a: 1 });
    const sidecars = readdirSync(home).filter((f) => f.includes(".broken-"));
    expect(sidecars).toHaveLength(1);
    expect(readFileSync(join(home, sidecars[0]!), "utf8")).toBe("{ not json");
  });
});

describe("file-ops temporary file name", () => {
  let home: string;
  let target: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "file-ops-tmp-"));
    target = join(home, "settings.json");
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const apply = (key: string) =>
    applyFiles(
      new Map([
        [
          target,
          [
            {
              format: "json" as const,
              mergeMode: "key-targeted" as const,
              keyPath: key,
              content: true,
            },
          ],
        ],
      ]),
      { agentHome: home, log: () => {} },
    );

  it("leaves the temporary file of another writer in place", async () => {
    writeFileSync(target, JSON.stringify({ theme: "dark" }));
    writeFileSync(`${target}.${process.pid}.tmp`, "stale");
    const theirs = `${target}.tmp`;
    writeFileSync(theirs, '{"hooks":"from a kit"}');
    await apply("mine");
    expect(readFileSync(theirs, "utf8")).toBe('{"hooks":"from a kit"}');
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({
      theme: "dark",
      mine: true,
    });
    expect(readdirSync(home).sort()).toEqual([
      "settings.json",
      "settings.json.tmp",
    ]);
  });
});

describe("file-ops removal of what the platform wrote", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "file-ops-rm-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const ctx = () => ({ agentHome: home, log: () => {} });

  it("a delete against a file that is not there creates nothing", async () => {
    const target = join(home, "hosts.yml");
    await applyFiles(
      new Map([
        [
          target,
          [
            {
              format: "yaml",
              mergeMode: "key-targeted",
              content: undefined,
              delete: true,
              keys: ["github.com"],
            },
          ],
        ],
      ]),
      ctx(),
    );
    expect(existsSync(target)).toBe(false);
  });
});

describe("file-ops settings lock", () => {
  let home: string;
  let target: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "file-ops-lock-"));
    target = join(home, "settings.json");
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const lock = () => `${target}.lock`;
  const apply = (
    key: string,
    content: unknown = true,
    onUnparseable?: FileOpsContext["onUnparseable"],
  ) =>
    applyFiles(
      new Map([
        [
          target,
          [
            {
              format: "json" as const,
              mergeMode: "key-targeted" as const,
              keyPath: key,
              content,
            },
          ],
        ],
      ]),
      { agentHome: home, log: () => {}, onUnparseable },
    );
  const read = () =>
    JSON.parse(readFileSync(target, "utf8")) as Record<string, unknown>;

  it("reads the file after it takes the lock, so a change another writer lands while it waits survives", async () => {
    writeFileSync(target, JSON.stringify({ theme: "dark" }));
    writeFileSync(lock(), String(process.pid));
    const pending = apply("permissions.defaultMode", "plan");
    await new Promise((done) => setTimeout(done, 50));
    writeFileSync(
      target,
      JSON.stringify({
        theme: "dark",
        modelSettings: { opus: { autoCompactWindow: 1000 } },
      }),
    );
    rmSync(lock());
    await pending;
    expect(read()).toEqual({
      theme: "dark",
      modelSettings: { opus: { autoCompactWindow: 1000 } },
      permissions: { defaultMode: "plan" },
    });
    expect(existsSync(lock())).toBe(false);
  });

  it("refuses to write while another living writer holds the lock, and says why", async () => {
    writeFileSync(target, JSON.stringify({ theme: "dark" }));
    const holder = `${process.pid}:theirs`;
    writeFileSync(lock(), holder);
    await expect(apply("mine", true, "throw")).rejects.toThrow(
      /settings\.json\.lock stayed locked/,
    );
    expect(read()).toEqual({ theme: "dark" });
    expect(readFileSync(lock(), "utf8")).toBe(holder);
  });

  it("logs a lock it cannot take instead of failing a caller that is not strict", async () => {
    writeFileSync(target, JSON.stringify({ theme: "dark" }));
    writeFileSync(lock(), `${process.pid}:theirs`);
    const logs: string[] = [];
    await applyFiles(
      new Map([
        [
          target,
          [
            {
              format: "json" as const,
              mergeMode: "key-targeted" as const,
              keyPath: "mine",
              content: true,
            },
          ],
        ],
      ]),
      { agentHome: home, log: (line) => logs.push(line) },
    );
    expect(read()).toEqual({ theme: "dark" });
    expect(logs.join("\n")).toMatch(/settings\.json\.lock stayed locked/);
  });

  it("breaks an old lock whose text names no live writer", async () => {
    writeFileSync(target, JSON.stringify({ theme: "dark" }));
    writeFileSync(lock(), "kit");
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(lock(), longAgo, longAgo);
    await apply("mine");
    expect(read()).toEqual({ theme: "dark", mine: true });
    expect(existsSync(lock())).toBe(false);
  });

  it("breaks a lock left behind by a writer that died inside its section", async () => {
    writeFileSync(target, JSON.stringify({ theme: "dark" }));
    const dead = spawnSync(process.execPath, ["-e", ""]).pid!;
    writeFileSync(lock(), `${dead}:gone`);
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(lock(), longAgo, longAgo);
    await apply("mine");
    expect(read()).toEqual({ theme: "dark", mine: true });
    expect(existsSync(lock())).toBe(false);
  });
});
