import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha consent change <changeId> [--wait] [--timeout seconds] [--interval seconds]
  Where a revoke, an erase or a consent write stands: each effect (collection, audiences, every
  destination, derived data, raw events) is pending, done, failed or not_applicable. --wait reads
  again until nothing is pending (default 900 s, the longest removal window of an event receiver or
  an ad audience) and exits non-zero when an effect failed.`;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Change {
  changeId: string;
  status: "pending" | "completed" | "failed";
}

function seconds(e: Env, flag: string, dflt: number): number {
  const v = str(e.args, flag);
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw usage(`${flag} <seconds>`);
  return n;
}

/**
 * `consent change <changeId> [--wait]` on the management API (GET /consent/changes/{changeId}, CS-34).
 * Not a command of its own: `consent` (lookup.ts) passes the sub-command here.
 */
export async function consentChange(e: Env): Promise<unknown> {
  const a = e.args;
  const id = need(a, 2, USE);
  const c = client(e.ctx(), e.fetch);
  const path = `consent/changes/${encodeURIComponent(id)}`;
  let x = (await c.mgmt("GET", path)) as Change;
  if (!has(a, "--wait")) return x;
  const timeout = seconds(e, "--timeout", 900);
  const interval = seconds(e, "--interval", 2) * 1000;
  const until = Date.now() + timeout * 1000;
  while (x.status === "pending") {
    const left = until - Date.now();
    if (left <= 0)
      throw new CliError(
        `change ${x.changeId} is still pending after ${timeout} s (it keeps running)`,
        EXIT.UNAVAILABLE,
      );
    await sleep(Math.min(interval, left));
    x = (await c.mgmt("GET", path)) as Change;
  }
  if (x.status === "failed") throw new CliError(`change ${x.changeId} failed`);
  return x;
}
