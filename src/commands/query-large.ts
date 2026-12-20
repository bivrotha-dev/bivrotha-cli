import { writeFileSync } from "node:fs";
import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Client } from "../http.ts";
import type { Env } from "./env.ts";

/**
 * AJ-102: `bivrotha query json --all` follows `nextCursor` and returns every row; `--async [--format
 * csv|ndjson] [--out file.csv.gz]` queues the query as a job, polls it until it is done and
 * downloads the gzip file (to --out, or the file's name when --out is a directory-less default).
 */
export const LARGE_HELP = `bivrotha query json '<json>' --all
  Follows nextCursor page by page and returns every row (up to 100,000 rows deep; use --async beyond).
bivrotha query json '<json>' --async [--format csv|ndjson] [--out result.csv.gz] [--timeout seconds] [--interval seconds]
  Queues the query as a job (range up to your retention, up to 1,000,000 rows), waits for it and
  saves the gzip file. Without --out it prints the job, including its resultUrl (valid 24 hours).`;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
type Page = { rows?: unknown[]; nextCursor?: string | null };

/** Every page of a query: the body is sent again with the cursor of the previous page. */
export async function allPages(
  c: Client,
  body: Record<string, unknown>,
  limit = 1000,
): Promise<{ rows: unknown[]; pages: number }> {
  const rows: unknown[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = (await c.mgmt("POST", "analytics/query", {
      query: { envelope: "1" },
      body: { limit, ...body, ...(cursor ? { cursor } : {}) },
    })) as Page;
    rows.push(...(page.rows ?? []));
    cursor = page.nextCursor ?? undefined;
    pages++;
  } while (cursor);
  return { rows, pages };
}

interface Job {
  id: string;
  status: string;
  rows: number | null;
  bytes: number | null;
  error: string | null;
  resultUrl: string | null;
  expiresAt: string | null;
}

/** Queues the query, waits for the job and saves its file when `--out` is given. */
export async function asyncQuery(
  e: Env,
  c: Client,
  body: Record<string, unknown>,
): Promise<unknown> {
  const a = e.args;
  const format = str(a, "--format") ?? "csv";
  if (format !== "csv" && format !== "ndjson") throw usage("--format is csv or ndjson with --async");
  const num = (flag: string, d: number) => {
    const v = str(a, flag);
    if (v === undefined) return d;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw usage(`${flag} <seconds>`);
    return n;
  };
  const timeout = num("--timeout", 600) * 1000;
  const interval = num("--interval", 2) * 1000;
  const accepted = (await c.mgmt("POST", "analytics/query", {
    query: { async: "1", format },
    body,
  })) as { jobId: string };
  const until = Date.now() + timeout;
  let job: Job;
  for (;;) {
    job = (await c.mgmt("GET", `analytics/jobs/${encodeURIComponent(accepted.jobId)}`)) as Job;
    if (job.status === "done") break;
    if (["failed", "cancelled", "expired"].includes(job.status))
      throw new CliError(`job ${job.id} ${job.status}${job.error ? `: ${job.error}` : ""}`);
    if (Date.now() >= until) {
      e.io.err(`check it with: bivrotha analytics-jobs get ${job.id}\n`);
      throw new CliError(
        `job ${job.id} still ${job.status} after ${timeout / 1000} s`,
        EXIT.UNAVAILABLE,
      );
    }
    await sleep(interval);
  }
  const out = str(a, "--out");
  if (!out || !job.resultUrl) return job;
  // the signed link needs no Authorization header; the body is gzip as stored
  const r = await c.fetch(job.resultUrl, { headers: { "accept-encoding": "identity" } });
  if (!r.ok) throw new CliError(`download failed: ${r.status}`, EXIT.UNAVAILABLE);
  writeFileSync(out, Buffer.from(await r.arrayBuffer()));
  return { ...job, savedTo: out };
}

/** Whether the query asks for either of the two large-query forms. */
export const isLarge = (e: Env): boolean => has(e.args, "--async") || has(e.args, "--all");
