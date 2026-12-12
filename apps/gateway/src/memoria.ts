/**
 * Memory per app, written to the log every 15 minutes (12-dic-2026).
 *
 * Render's metrics show only the whole service, and since 7-dic its memory
 * climbs for about 2.5 days until the instance is killed and restarted. Every
 * app runs in this one service, each as its own process tree (the gateway
 * spawns `tsx`, which starts node), so the gateway sums the resident memory of
 * each child's tree from /proc and logs one line. Linux only; elsewhere, or
 * when /proc cannot be read, it logs nothing. Read-only: it never kills or
 * restarts anything.
 */
import { readdirSync, readFileSync } from "node:fs";

/** "VmRSS:   123456 kB" → bytes; undefined when the line is missing (a zombie). */
export function rssFromStatus(status: string): number | undefined {
  const m = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status);
  return m === null ? undefined : Number(m[1]) * 1024;
}

/** The parent pid from /proc/<pid>/stat; the command name may hold spaces and parentheses, so it is read after the last ")". */
export function ppidFromStat(stat: string): number | undefined {
  const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const ppid = Number(rest[1]);
  return Number.isInteger(ppid) ? ppid : undefined;
}

export interface ProcInfo {
  readonly pid: number;
  readonly ppid: number;
  readonly rss: number;
}

/** Resident memory of a process and all its descendants. */
export function treeRss(root: number, procs: readonly ProcInfo[]): number {
  const children = new Map<number, number[]>();
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p.pid]);
  const rss = new Map(procs.map((p) => [p.pid, p.rss]));
  let total = 0;
  const seen = new Set<number>();
  const stack = [root];
  while (stack.length > 0) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    total += rss.get(pid) ?? 0;
    stack.push(...(children.get(pid) ?? []));
  }
  return total;
}

/** Every process readable in /proc; empty when /proc is not there. */
export function readProcs(proc = "/proc"): ProcInfo[] {
  let entries: string[];
  try {
    entries = readdirSync(proc).filter((e) => /^\d+$/.test(e));
  } catch {
    return [];
  }
  const out: ProcInfo[] = [];
  for (const e of entries) {
    try {
      const ppid = ppidFromStat(readFileSync(`${proc}/${e}/stat`, "utf8"));
      const rss = rssFromStatus(readFileSync(`${proc}/${e}/status`, "utf8"));
      if (ppid !== undefined && rss !== undefined) out.push({ pid: Number(e), ppid, rss });
    } catch {
      // The process ended while being read.
    }
  }
  return out;
}

/** "memoria MB: gateway=80 web=210 comercios=640 total=930", or undefined when nothing could be read. */
export function memoryLine(gatewayPid: number, apps: readonly { name: string; pid: number | undefined }[], procs: readonly ProcInfo[]): string | undefined {
  if (procs.length === 0) return undefined;
  const mb = (b: number) => Math.round(b / 1_048_576);
  const own = procs.find((p) => p.pid === gatewayPid)?.rss ?? 0;
  const parts = apps.filter((a) => a.pid !== undefined).map((a) => ({ name: a.name, rss: treeRss(a.pid!, procs) }));
  const total = own + parts.reduce((s, p) => s + p.rss, 0);
  return `memoria MB: gateway=${mb(own)} ${parts.map((p) => `${p.name}=${mb(p.rss)}`).join(" ")} total=${mb(total)}`;
}
