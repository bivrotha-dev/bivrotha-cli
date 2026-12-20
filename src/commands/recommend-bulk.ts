import { readFileSync } from "node:fs";
import { CliError, EXIT, has, str, usage } from "../args.ts";
import { client } from "../http.ts";
import { explicitMode } from "../output.ts";
import type { Env } from "./env.ts";

const enc = encodeURIComponent;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const BULK_USE = `bivrotha recommend bulk create --slot <slot> (--audience <id> | --subjects file.txt) [--limit 5] [--purpose p] [--skip-non-personal] [--body req.json] [--destination <connectionId>] [--prefix p] [--key k] [--wait]
bivrotha recommend bulk status <id> | list | cancel <id>
bivrotha recommend bulk download <id> > rows.ndjson
  Ranks one recommend request for a whole audience or a list of up to 100,000 subjects in the
  background (POST /recommend/bulk, RC-49; needs data.export). --subjects is a file with one subject
  per line; --body is a recommend body (without the person) the flags are laid over; --limit is 1 to 20.
  --skip-non-personal leaves out, and does not bill, a recipient whose answer is not personal.
  --wait polls until the run ends (exit 1 when it failed; --timeout seconds, default 7200). download
  prints one {subject, recId, strategy, items, personalized, fallback} line per recipient.`;

/** The create body from the flags. Exported for the tests. */
export function bulkBody(e: Env): Record<string, unknown> {
  const a = e.args;
  const bodyFile = str(a, "--body");
  let request: Record<string, unknown> = {};
  if (bodyFile) {
    try {
      request = JSON.parse(readFileSync(bodyFile, "utf8")) as Record<string, unknown>;
    } catch (err) {
      throw usage(`--body must be a JSON file (${(err as Error).message})\n${BULK_USE}`);
    }
    if (!request || typeof request !== "object" || Array.isArray(request))
      throw usage(`--body must be a JSON object\n${BULK_USE}`);
  }
  const slot = str(a, "--slot");
  const limit = str(a, "--limit");
  if (limit !== undefined && !/^\d+$/.test(limit))
    throw usage(`--limit <whole number>\n${BULK_USE}`);
  const purpose = str(a, "--purpose");
  request = {
    ...request,
    ...(slot ? { slot } : {}),
    ...(limit ? { limit: Number(limit) } : {}),
    ...(purpose ? { purpose } : {}),
  };
  const audience = str(a, "--audience");
  const subjectsFile = str(a, "--subjects");
  if (!!audience === !!subjectsFile) throw usage(`one of --audience and --subjects\n${BULK_USE}`);
  let subjects: string[] | undefined;
  if (subjectsFile) {
    try {
      subjects = readFileSync(subjectsFile, "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
    } catch (err) {
      throw usage(`--subjects must be a readable file (${(err as Error).message})\n${BULK_USE}`);
    }
  }
  const connection = str(a, "--destination");
  const prefix = str(a, "--prefix");
  const key = str(a, "--key");
  return {
    request,
    ...(audience ? { audienceId: audience } : { subjects }),
    ...(has(a, "--skip-non-personal") ? { skipNonPersonal: true } : {}),
    ...(connection
      ? { destination: { connectionId: connection, ...(prefix ? { prefix } : {}) } }
      : {}),
    ...(key ? { idempotencyKey: key } : {}),
  };
}

interface Run {
  id: string;
  status: string;
  total: number;
  done: number;
  skipped: number;
  error: string | null;
  resultUrl: string | null;
}

/** `recommend bulk ...` (RC-49). Not a command of its own: `recommend` (lookup.ts) passes `bulk` here. */
export async function recommendBulk(e: Env): Promise<unknown> {
  const a = e.args;
  if (has(a, "--help")) return BULK_USE;
  const c = client(e.ctx(), e.fetch);
  const verb = a.pos[2];
  const id = a.pos[3];
  const need = () => {
    if (!id) throw usage(BULK_USE);
    return id;
  };
  if (verb === "create") {
    const queued = (await c.mgmt("POST", "recommend/bulk", { body: bulkBody(e) })) as {
      id: string;
      status: string;
      total: number;
    };
    if (!has(a, "--wait")) return queued;
    const timeout = Number(str(a, "--timeout") ?? 7200) * 1000;
    const interval = Number(str(a, "--interval") ?? 5) * 1000;
    const until = Date.now() + timeout;
    for (;;) {
      const r = (await c.mgmt("GET", `recommend/bulk/${enc(queued.id)}`)) as Run;
      if (r.status === "failed" || r.status === "cancelled")
        throw new CliError(`bulk run ${r.id} ${r.status}${r.error ? `: ${r.error}` : ""}`);
      if (r.status === "done") {
        if (!explicitMode(a))
          e.io.out(`${r.done} rows, ${r.skipped} skipped of ${r.total}\n${r.resultUrl ?? ""}\n`);
        return explicitMode(a) ? r : 0;
      }
      const left = until - Date.now();
      if (left <= 0)
        throw new CliError(
          `bulk run ${queued.id} is still ${r.status} after ${timeout / 1000} s (it keeps running)`,
          EXIT.UNAVAILABLE,
        );
      await sleep(Math.min(interval, left));
    }
  }
  if (verb === "status") return c.mgmt("GET", `recommend/bulk/${enc(need())}`);
  if (verb === "list") return c.mgmt("GET", "recommend/bulk", { list: true });
  if (verb === "cancel") return c.mgmt("DELETE", `recommend/bulk/${enc(need())}`);
  if (verb === "download") {
    const r = (await c.mgmt("GET", `recommend/bulk/${enc(need())}`)) as Run;
    if (!r.resultUrl)
      throw new CliError(`bulk run ${r.id} is ${r.status}: it has no result yet`, EXIT.ERROR);
    // the link is its own credential: no token goes to it
    const res = await e.fetch(r.resultUrl, {
      method: "GET",
      headers: { "accept-encoding": "gzip" },
    });
    if (!res.ok)
      throw new CliError(`result download: HTTP ${res.status} http_${res.status}`, EXIT.ERROR);
    e.io.out(await res.text());
    return 0;
  }
  throw usage(BULK_USE);
}
