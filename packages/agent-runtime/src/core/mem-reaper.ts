import { readdirSync, readFileSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";

export interface ProcEntry {
  pid: number;
  ppid: number;
  name: string;
  rssBytes: number;
}

export function readMeminfoBytes(
  key: string,
  path = "/proc/meminfo",
): number | null {
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.startsWith(`${key}:`)) {
        const kb = Number.parseInt(line.slice(key.length + 1), 10);
        if (Number.isFinite(kb)) return kb * 1024;
      }
    }
  } catch {}
  return null;
}

export function readProcTable(): ProcEntry[] {
  const entries: ProcEntry[] = [];
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    return entries;
  }
  for (const dir of names) {
    const pid = Number(dir);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try {
      const status = readFileSync(`/proc/${dir}/status`, "utf8");
      let name = "";
      let ppid = 0;
      let rssBytes = 0;
      for (const line of status.split("\n")) {
        if (line.startsWith("Name:")) name = line.slice(5).trim();
        else if (line.startsWith("PPid:")) ppid = Number(line.slice(5).trim());
        else if (line.startsWith("VmRSS:"))
          rssBytes = Number.parseInt(line.slice(6), 10) * 1024;
      }
      entries.push({ pid, ppid, name, rssBytes });
    } catch {}
  }
  return entries;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Picks which process a memory-pressure reap
 * sacrifices. The root (agent-runtime) and its direct children — the harness,
 * PTY harnesses, the pod service, per-connection sshds — are the supervised
 * platform processes and are never picked. Some harnesses run the conversation
 * itself one level further down: claude-agent-acp is an adapter, and each
 * Session's `claude` process is its child. The harness's runtime manifest names
 * those processes in `agentProcesses`, and a direct child of a harness with
 * such a name is protected too; the same name deeper down is a tool the agent
 * started, and stays a candidate. The victim is the largest-RSS unprotected
 * descendant at depth two or deeper, a tool process whose death the harness
 * observes as a failed command and can recover from inside the turn. Null when
 * only protected processes remain (the harness itself is the hog) — the caller
 * can only log and let the kernel decide.
 */
export function pickVictim(
  table: ProcEntry[],
  rootPid: number,
  agentProcesses: readonly string[] = [],
): ProcEntry | null {
  const children = new Map<number, ProcEntry[]>();
  for (const e of table) {
    const siblings = children.get(e.ppid) ?? [];
    siblings.push(e);
    children.set(e.ppid, siblings);
  }
  const isProtected = (e: ProcEntry, depth: number): boolean =>
    depth === 0 || (depth === 1 && agentProcesses.includes(e.name));
  let victim: ProcEntry | null = null;
  const walk = (pid: number, depth: number): void => {
    for (const child of children.get(pid) ?? []) {
      if (
        !isProtected(child, depth) &&
        (victim === null || child.rssBytes > victim.rssBytes)
      )
        victim = child;
      walk(child.pid, depth + 1);
    }
  };
  walk(rootPid, 0);
  return victim;
}

const mib = (n: number) => Math.round(n / 1_048_576);

export interface MemSample {
  used: number;
  limit: number;
  text: string;
}

export function machineUsage(meminfo = "/proc/meminfo"): MemSample | null {
  const total = readMeminfoBytes("MemTotal", meminfo);
  const available = readMeminfoBytes("MemAvailable", meminfo);
  if (total === null || available === null || total <= 0) return null;
  const used = Math.max(0, total - available);
  return { used, limit: total, text: `machine ${mib(used)}/${mib(total)}MB` };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Watches memory pressure and sacrifices a tool
 * process before the kernel kills something the agent cannot recover from.
 * Where the ceiling lives: a machine's memory is bounded by the hypervisor,
 * so the kernel's MemAvailable estimate in /proc/meminfo is the headroom
 * signal — it already discounts reclaimable cache, which a plain
 * total-minus-free would count as used and reap on an idle guest. Both
 * MemTotal and MemAvailable are re-read every cycle rather than fixed at
 * start, because a balloon device can take memory back from a running guest.
 */
export function startMemReaper(opts: {
  thresholdFraction: number;
  agentProcesses?: readonly string[];
  log: (msg: string) => void;
  pollMs?: number;
}): void {
  if (readMeminfoBytes("MemAvailable") === null) {
    opts.log("no readable memory limit; reaper disabled");
    return;
  }
  opts.log("watching the machine's memory");
  setInterval(() => {
    try {
      const sample = machineUsage();
      if (sample === null) return;
      if (sample.used / sample.limit < opts.thresholdFraction) return;
      const usage = sample.text;
      const victim = pickVictim(
        readProcTable(),
        process.pid,
        opts.agentProcesses,
      );
      if (victim === null) {
        opts.log(`at ${usage} with only protected processes; cannot reap`);
        return;
      }
      try {
        process.kill(victim.pid, "SIGKILL");
        opts.log(
          `killed pid ${String(victim.pid)} (${victim.name}, ${mib(victim.rssBytes)}MB) at ${usage}`,
        );
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ESRCH")
          opts.log(
            `failed to kill pid ${String(victim.pid)}: ${String(code ?? err)}`,
          );
      }
    } catch (err) {
      opts.log(`poll failed: ${(err as Error).message}`);
    }
  }, opts.pollMs ?? 2_000).unref();
}

export function startRuntimeMetrics(opts?: {
  intervalMs?: number;
  log?: (msg: string) => void;
}): void {
  const log = opts?.log ?? ((msg: string) => process.stderr.write(msg));
  const eld = monitorEventLoopDelay({ resolution: 20 });
  eld.enable();
  let prevCpu = process.cpuUsage();
  let prevAt = Date.now();
  setInterval(() => {
    try {
      const maxMs = eld.max / 1e6;
      const p99Ms = eld.percentile(99) / 1e6;
      eld.reset();
      const cpu = process.cpuUsage(prevCpu);
      prevCpu = process.cpuUsage();
      const now = Date.now();
      const wallMs = Math.max(1, now - prevAt);
      prevAt = now;
      const cpuPct = Math.round(
        ((cpu.user + cpu.system) / 1000 / wallMs) * 100,
      );
      const mu = process.memoryUsage();
      const sample = machineUsage();
      const machineStr = sample ? ` ${sample.text}` : "";
      const memStr = `rss=${mib(mu.rss)}MB heap=${mib(mu.heapUsed)}/${mib(mu.heapTotal)}MB cpu=${cpuPct}%${machineStr}`;
      if (maxMs >= 1_000) {
        log(
          `[eventloop] blocked up to ${Math.round(maxMs)}ms (p99 ${Math.round(p99Ms)}ms) in last 10s — ${memStr}\n`,
        );
      } else if (sample !== null && sample.used / sample.limit >= 0.85) {
        log(`[mem] high memory usage — ${memStr}\n`);
      }
    } catch {}
  }, opts?.intervalMs ?? 10_000).unref();
}
