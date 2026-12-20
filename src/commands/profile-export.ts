import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { createGzip } from "node:zlib";
import { type Args, has, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha profile export [--updated-after <iso|7d>] [--audience <id>] [--include a,b] [--purpose p]
  [--source first_party|all] [--limit n] [--cursor c] [--out file.ndjson[.gz]]
  Writes the consent-gated profile documents, one JSON object per line, following the cursors
  (GET /profiles/export). Without --out the lines go to stdout and the summary to stderr.
  --updated-after  only profiles that changed since then, oldest change first; an erased profile is
                   {"profileId","deleted":true,"deletedAt"}. Pass the asOf of the last run.
  --audience       only the members of one audience
  --include        sections of each document (traits, aspects, preferences, interests, segments,
                   predictions, computed, state, consent, activity, identities, flags, groups)
  --source         first_party leaves values from the network out
  --limit          stop after n documents (the summary has the cursor to continue)
  --cursor         continue a walk from the "next" of an earlier run (same filters)
  --out            a file; a name ending in .gz is gzipped
  Prints {count, asOf, next, file}: asOf is the --updated-after of the next run; when next is not
  null the walk stopped early (--limit) and --cursor next continues it.`;

/** A flag's value; a flag given without one is a usage error rather than a silently ignored option. */
function val(a: Args, flag: string): string | undefined {
  if (a.flags.get(flag) === true) throw usage(`${flag} needs a value`);
  return str(a, flag);
}

interface Page {
  profiles: unknown[];
  next: string | null;
  asOf: string;
}

/** The time of `--updated-after`: an RFC 3339 time, a date, or "7d"/"24h"/"30m" ago. */
function sinceOf(v: string, now: number): string {
  const m = /^(\d+)([dhm])$/.exec(v);
  const unit = { d: 86_400_000, h: 3_600_000, m: 60_000 };
  const t = m ? now - Number(m[1]) * unit[m[2] as "d" | "h" | "m"] : new Date(v).getTime();
  if (Number.isNaN(t)) throw usage(`--updated-after is not a time: ${v}`);
  return new Date(t).toISOString();
}

/**
 * `profile export`: pages through GET /profiles/export (200 documents a request, following `next`)
 * and writes the documents as ndjson to `--out` (gzip when it ends in .gz) or stdout. Not a command
 * of its own: `profile` (lookup.ts) passes the sub-command here.
 */
export async function profileExport(e: Env, now = Date.now()): Promise<unknown> {
  const a = e.args;
  if (has(a, "--help")) return e.io.out(USE);
  const c = client(e.ctx(), e.fetch);
  const after = val(a, "--updated-after");
  const total = val(a, "--limit");
  if (total !== undefined && !/^[1-9]\d{0,6}$/.test(total))
    throw usage("--limit is a positive integer");
  const source = val(a, "--source");
  if (source !== undefined && source !== "first_party" && source !== "all")
    throw usage("--source is first_party or all");
  const out = val(a, "--out");
  const query = {
    ...(after ? { updatedAfter: sinceOf(after, now) } : {}),
    ...(val(a, "--audience") ? { audience: val(a, "--audience") } : {}),
    ...(val(a, "--include") ? { include: val(a, "--include") } : {}),
    ...(val(a, "--purpose") ? { purpose: val(a, "--purpose") } : {}),
    ...(source ? { source } : {}),
    ...(c.ctx.property ? { property: c.ctx.property } : {}),
  };
  let cursor = val(a, "--cursor");
  const sink = out?.endsWith(".gz") ? createGzip() : undefined;
  const file = out ? createWriteStream(out) : undefined;
  if (sink && file) sink.pipe(file);
  const write = async (line: string) => {
    if (!file) return e.io.out(`${line}\n`);
    const w = sink ?? file;
    if (!w.write(`${line}\n`)) await once(w, "drain");
  };
  let count = 0;
  let asOf = "";
  let next: string | null = null;
  try {
    for (;;) {
      const want = total === undefined ? 200 : Math.min(200, Number(total) - count);
      const page = (await c.mgmt("GET", "profiles/export", {
        query: { ...query, ...(cursor ? { cursor } : {}), limit: want },
      })) as Page;
      asOf = page.asOf;
      for (const d of page.profiles) await write(JSON.stringify(d));
      count += page.profiles.length;
      next = page.next;
      if (!next || (total !== undefined && count >= Number(total))) break;
      cursor = next;
    }
  } finally {
    const end = sink ?? file;
    if (end) {
      end.end();
      await once(file ?? end, "finish");
    }
  }
  const summary = { count, asOf, next, ...(out ? { file: out } : {}) };
  if (out) return summary;
  e.io.err(JSON.stringify(summary));
  return 0;
}

