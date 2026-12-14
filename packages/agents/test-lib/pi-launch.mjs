import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../pi-agent/", import.meta.url));
const share = join(root, "rootfs/usr/local/share/pi-platform");
const extensions = join(share, "extensions");
const modules = join(extensions, "pi-dynamic-providers/node_modules");
const cli = join(modules, "@earendil-works/pi-coding-agent/dist/cli.js");
const piAcp = join(modules, "pi-acp/dist/index.js");
const ALL_DIALECTS = ["anthropic-messages", "openai-chat", "openai-responses"];

// UNIT_BOUNDARY_DESCRIPTION: builds a temporary Pi home on the host with shims for pi, mise, and optionally pi-acp and harness-chat, builds Model Router catalog entries, and drives Pi over its JSON-line RPC protocol.
export function createPiHome(prefix, { settings, mcp, acp = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), prefix));
  const shared = join(home, ".pi/agent");
  const bin = join(home, "bin");
  mkdirSync(shared, { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "pi"), `#!/bin/sh\nexec '${process.execPath}' '${cli}' "$@"\n`, { mode: 0o755 });
  writeFileSync(join(bin, "mise"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const piPlatform = join(home, "pi-platform");
  const wrapper = readFileSync(join(root, "rootfs/usr/local/bin/pi-platform"), "utf8").replace(
    "/usr/local/share/pi-platform/extensions",
    extensions,
  );
  writeFileSync(piPlatform, wrapper, { mode: 0o755 });
  const writeSettings = (value) => writeFileSync(join(shared, "settings.json"), JSON.stringify(value));
  if (settings !== undefined) writeSettings(settings);
  if (mcp !== undefined) writeFileSync(join(shared, "mcp.json"), JSON.stringify(mcp));
  let work;
  let harnessChat;
  if (acp) {
    work = join(home, "work");
    mkdirSync(work);
    writeFileSync(join(bin, "pi-acp"), `#!/bin/sh\nexec '${process.execPath}' '${piAcp}' "$@"\n`, { mode: 0o755 });
    harnessChat = join(home, "harness-chat");
    const chat = readFileSync(join(root, "rootfs/usr/local/bin/harness-chat"), "utf8").replaceAll(
      "/usr/local/share/pi-platform/",
      `${share}/`,
    );
    writeFileSync(harnessChat, chat, { mode: 0o755 });
  }
  return {
    root,
    home,
    shared,
    work,
    piPlatform,
    harnessChat,
    writeSettings,
    env: (extra = {}) => ({
      PATH: `${bin}:${process.env.PATH}`,
      HOME: home,
      PI_OFFLINE: "1",
      ...(acp && { PI_ACP_PI_COMMAND: piPlatform }),
      ...extra,
    }),
    remove: () => rmSync(home, { recursive: true, force: true }),
  };
}

export function piCatalogEntry(id, { description, ...metadata } = {}) {
  const slash = id.indexOf("/");
  const alias = metadata.alias ?? id.slice(0, slash);
  const upstreamId = metadata.upstreamId ?? id.slice(slash + 1);
  return {
    id,
    object: "model",
    owned_by: alias,
    display_name: upstreamId,
    description: description ?? alias,
    metadata: {
      alias,
      upstreamId,
      dialects: ALL_DIALECTS,
      contextWindow: 200000,
      maxOutputTokens: 8192,
      reasoning: true,
      vision: true,
      cacheControl: null,
      thinkingFormat: null,
      prices: null,
      ...metadata,
    },
  };
}

export function startPiRpc(piHome, { env = {}, args = ["--no-session"], timeoutMs = 60_000 } = {}) {
  const child = spawn(
    "/bin/sh",
    [piHome.piPlatform, "--mode", "rpc", ...args, "--no-extensions", "--no-skills", "--no-prompt-templates"],
    { cwd: piHome.home, env: piHome.env(env), stdio: ["pipe", "pipe", "pipe"] },
  );
  let errors = "";
  let output = "";
  const pending = new Map();
  child.stderr.on("data", (d) => {
    errors += d;
  });
  child.stdout.on("data", (data) => {
    output += data;
    const lines = output.split("\n");
    output = lines.pop() ?? "";
    for (const line of lines) {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.type === "response" && message.id && pending.has(message.id)) {
        const entry = pending.get(message.id);
        if (entry.command !== undefined && message.command !== entry.command) {
          entry.reject(new Error(`expected response for ${entry.command}, got ${message.command}`));
        } else {
          entry.resolve(message);
        }
      } else if (message.type === "agent_end" && pending.has("agent_end")) {
        pending.get("agent_end").resolve(message);
      }
    }
  });
  child.once("exit", (code) => {
    for (const entry of [...pending.values()]) {
      entry.reject(new Error(`pi exited ${code}: ${errors.slice(-800)}`));
    }
  });
  const send = (msg) => {
    child.stdin.write(`${JSON.stringify(msg)}\n`);
  };
  const wait = (key, label, ms, command) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(new Error(`${label} timed out: ${errors.slice(-800)}`));
      }, ms);
      pending.set(key, {
        command,
        resolve: (m) => {
          clearTimeout(timer);
          pending.delete(key);
          resolve(m);
        },
        reject: (e) => {
          clearTimeout(timer);
          pending.delete(key);
          reject(e);
        },
      });
    });
  const rpc = (msg, ms = timeoutMs) => {
    const id = msg.id ?? `${msg.type}-${Math.random().toString(36).slice(2)}`;
    const answer = wait(id, msg.type, ms, msg.type);
    send({ ...msg, id });
    return answer;
  };
  const turn = (text, ms = timeoutMs) => {
    const ended = wait("agent_end", "turn", ms);
    send({ type: "prompt", message: text });
    return ended;
  };
  const stop = async () => {
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  };
  return { child, rpc, turn, send, stop, errors: () => errors };
}
