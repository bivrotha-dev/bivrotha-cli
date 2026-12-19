import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { listAll, listQuery } from "../resources.ts";
import type { Env } from "./env.ts";

export const JOBS_HELP = `bivrotha jobs list [--kind=<area.verb>] [--status s1,s2] [--sort f] [--limit n] [--all]
bivrotha jobs get <id>
bivrotha jobs cancel <id>
bivrotha jobs wait <id> [--timeout seconds] [--interval seconds]
  Long-running management operations (imports, exports, bulk requests, backfills).
  status: queued, running, succeeded, failed, cancelled.
  wait polls until the job has ended (default: every 2 s, for at most 300 s) and prints it.
  Exit codes of wait: 0 succeeded, 1 failed or cancelled, 6 still running at the timeout.`;

type Job = { status?: string; error?: string | null };
const ended = (j: Job) => j.status !== "queued" && j.status !== "running";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Seconds from a flag (decimals allowed), or the default. */
function seconds(e: Env, flag: string, dflt: number): number {
  const v = str(e.args, flag);
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw usage(`${flag} <seconds>`);
  return n;
}

export async function jobs(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1] ?? "list";
  if (sub === "list" || sub === "ls") {
    // --kind is not a registered value flag: only the --kind=<value> form carries a value
    if (has(a, "--kind") && str(a, "--kind") === undefined) throw usage("--kind=<area.verb>");
    const q = { ...listQuery(a), kind: str(a, "--kind"), status: str(a, "--status") };
    return has(a, "--all")
      ? listAll(c, "jobs", q, a, e.io.out)
      : c.mgmt("GET", "jobs", { query: q });
  }
  if (sub === "get" || sub === "show") {
    const id = need(a, 2, "bivrotha jobs get <id>");
    return c.mgmt("GET", `jobs/${encodeURIComponent(id)}`);
  }
  if (sub === "cancel") {
    const id = need(a, 2, "bivrotha jobs cancel <id>");
    return c.mgmt("POST", `jobs/${encodeURIComponent(id)}/cancel`);
  }
  if (sub === "wait") {
    const id = need(a, 2, "bivrotha jobs wait <id> [--timeout seconds] [--interval seconds]");
    const timeout = seconds(e, "--timeout", 300);
    const interval = seconds(e, "--interval", 2) * 1000;
    const until = Date.now() + timeout * 1000;
    for (;;) {
      const job = (await c.mgmt("GET", `jobs/${encodeURIComponent(id)}`)) as Job;
      if (job.status === "succeeded") return job;
      if (ended(job))
        throw new CliError(`job ${id} ${job.status}${job.error ? `: ${job.error}` : ""}`);
      const left = until - Date.now();
      if (left <= 0)
        throw new CliError(
          `job ${id} is still ${job.status} after ${timeout} s (it keeps running)`,
          EXIT.UNAVAILABLE,
        );
      await sleep(Math.min(interval, left));
    }
  }
  throw usage(JOBS_HELP);
}

export const command: Command = {
  names: ["jobs", "job"],
  run: jobs,
  summary: "list|get|cancel|wait: imports, exports and other long-running operations",
  help: { jobs: JOBS_HELP },
  complete: { jobs: ["list", "get", "cancel", "wait"] },
};
