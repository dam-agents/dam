import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const rootfs = fileURLToPath(new URL("../codex/rootfs/", import.meta.url));

// UNIT_BOUNDARY_DESCRIPTION: runs Codex's launch scripts as shipped, on the host, and returns the arguments each one would start codex with. A temporary home holds a stand-in codex that records its arguments and the platform instructions file; every helper a script sources under /usr/local/lib is read from the repository's rootfs instead, so a newly sourced helper needs no change here.
export function codexLaunch(prefix, instructions) {
  const home = mkdtempSync(join(tmpdir(), prefix));
  const argvFile = join(home, "argv");
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "bin/codex"), `#!/bin/sh\nprintf '%s\\0' "$@" > '${argvFile}'\n`, { mode: 0o755 });
  const agentsMd = join(home, "AGENTS.md");
  writeFileSync(agentsMd, instructions);
  return {
    home,
    agentsMd,
    source: (name) => readFileSync(join(rootfs, "usr/local/bin", name), "utf8"),
    script(name) {
      const moved = this.source(name)
        .replaceAll("/usr/local/lib/", join(rootfs, "usr/local/lib/"))
        .replace("/etc/AGENTS.md", agentsMd);
      const path = join(home, name);
      writeFileSync(path, moved, { mode: 0o755 });
      return path;
    },
    run(path, args, env) {
      execFileSync("/bin/sh", [path, ...args], {
        env: { PATH: `${home}/bin:${process.env.PATH}`, HOME: home, HARNESS_SESSION_ID: "s1", ...env },
      });
      return readFileSync(argvFile, "utf8").split("\0").slice(0, -1);
    },
    remove: () => rmSync(home, { recursive: true, force: true }),
  };
}
