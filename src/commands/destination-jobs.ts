import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const DEST_JOBS_HELP = `bivrotha destinations sync <destinationId> [bindingId] [--wait] [--timeout seconds] [--interval seconds]
bivrotha destinations sync-audience <audienceId> <bindingId> [--wait]
bivrotha destinations job <destinationId> <jobId>
bivrotha destinations replay <destinationId> [--from <time> --to <time>] [--failed | --status <status>]
                             [--event-id <id>]... [--event <name>]... [--subject <id>] [--count]
bivrotha destinations replays <destinationId> [replayId]
  sync: send the current members of the audience bound by <bindingId> (every binding of the destination
    without one) again; the job runs in the background. --wait follows it until it settles (exit 0 done,
    1 failed, 6 still running at the timeout).
  job: the progress of a replay, sync or reconcile: enqueued, sent, failed, retrying, skipped.
  replay: re-send past events. --failed is --status failed; --status takes failed, retry,
    skipped_consent, filtered or disabled (repeatable). --count only counts what would be sent.
    The window defaults to the last 24 hours when no --event-id is given.`;

const enc = encodeURIComponent;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function seconds(e: Env, flag: string, dflt: number): number {
  const v = str(e.args, flag);
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw usage(`${flag} <seconds>`);
  return n;
}

interface Job {
  jobId: string;
  status: string;
}

/** Polls a job until it is no longer running; exit 6 when --timeout passes first, 1 when it failed. */
async function follow(e: Env, destinationId: string, first: Job): Promise<unknown> {
  const c = client(e.ctx(), e.fetch);
  const timeout = seconds(e, "--timeout", 3600);
  const interval = seconds(e, "--interval", 5) * 1000;
  const until = Date.now() + timeout * 1000;
  let j = (await c.mgmt(
    "GET",
    `destinations/${enc(destinationId)}/jobs/${enc(first.jobId)}`,
  )) as Job;
  while (j.status === "running") {
    const left = until - Date.now();
    if (left <= 0)
      throw new CliError(
        `job ${j.jobId} is still running after ${timeout} s (it keeps running)`,
        EXIT.UNAVAILABLE,
      );
    await sleep(Math.min(interval, left));
    j = (await c.mgmt("GET", `destinations/${enc(destinationId)}/jobs/${enc(j.jobId)}`)) as Job;
  }
  if (j.status !== "done") throw new CliError(`job ${j.jobId} ${j.status}`);
  return j;
}

const DAY = 864e5;

/** `destinations sync|sync-audience|job|replay|replays`: destination jobs (IN-13, IN-14). */
export async function destinationJobs(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = a.pos[1];
  const c = client(e.ctx(), e.fetch);
  if (sub === "sync-audience") {
    const audience = need(a, 2, DEST_JOBS_HELP);
    const binding = need(a, 3, DEST_JOBS_HELP);
    const started = (await c.mgmt(
      "POST",
      `audiences/${enc(audience)}/destinations/${enc(binding)}/sync`,
      {
        body: {},
      },
    )) as Job;
    if (!has(a, "--wait")) return started;
    // the audience route does not name the destination: the binding view does
    const list = (await c.mgmt("GET", `audiences/${enc(audience)}/destinations`)) as {
      id: string;
      destinationId: string;
    }[];
    const dest = list.find((b) => b.id === binding)?.destinationId;
    if (!dest) throw new CliError("the binding is not on this audience", EXIT.NOT_FOUND);
    return follow(e, dest, started);
  }
  const id = need(a, 2, DEST_JOBS_HELP);
  const d = `destinations/${enc(id)}`;
  if (sub === "sync") {
    const binding = a.pos[3];
    if (binding === undefined) return c.mgmt("POST", `${d}/sync`, { body: {} });
    const started = (await c.mgmt("POST", `${d}/bindings/${enc(binding)}/sync`, {
      body: {},
    })) as Job;
    return has(a, "--wait") ? follow(e, id, started) : started;
  }
  if (sub === "job") return c.mgmt("GET", `${d}/jobs/${enc(need(a, 3, DEST_JOBS_HELP))}`);
  if (sub === "replays")
    return a.pos[3]
      ? c.mgmt("GET", `${d}/replays/${enc(a.pos[3])}`)
      : c.mgmt("GET", `${d}/replays`);
  const status = [...(a.all.get("--status") ?? []), ...(has(a, "--failed") ? ["failed"] : [])];
  const ids = a.all.get("--event-id") ?? [];
  const names = a.all.get("--event") ?? [];
  const from = str(a, "--from");
  const to = str(a, "--to");
  if ((from === undefined) !== (to === undefined)) throw usage("--from and --to go together");
  const windowed = from !== undefined || ids.length === 0;
  const now = Date.now();
  return c.mgmt("POST", `${d}/replay`, {
    body: {
      ...(windowed
        ? { from: from ?? new Date(now - DAY).toISOString(), to: to ?? new Date(now).toISOString() }
        : {}),
      ...(status.length ? { status } : {}),
      ...(ids.length ? { eventIds: ids } : {}),
      ...(names.length ? { events: names } : {}),
      ...(str(a, "--subject") ? { subject: str(a, "--subject") } : {}),
      // the body's dryRun is the service's count; the global --dry-run asks the platform to refuse a replay
      ...(has(a, "--count") ? { dryRun: true } : {}),
    },
  });
}

export const command: Command = {
  names: ["destinations", "destination", "dest"],
  when: (a) => ["sync", "sync-audience", "job", "replay", "replays"].includes(a.pos[1] ?? ""),
  run: destinationJobs,
  summary: "sync|replay|job|replays: send an audience again, re-send events, follow a job",
  help: { destinations: DEST_JOBS_HELP },
  complete: { destinations: ["sync", "sync-audience", "job", "replay", "replays"] },
};
