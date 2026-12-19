import { readFileSync } from "node:fs";
import { CliError, EXIT } from "./args.ts";
import type { Client } from "./http.ts";

/** Pairs per request of POST /v1/alias/batch. */
export const ALIAS_CHUNK = 1000;

export interface AliasPair {
  anonymousId: string;
  accountId: string;
  observedAt?: string;
}

const STATUSES = ["merged", "linked", "noop", "denied", "conflict", "frozen", "invalid"] as const;

/** One CSV line into cells: commas, double quotes with "" for a quote. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
const bad = (line: number, why: string) => new CliError(`line ${line}: ${why}`, EXIT.USAGE);

/**
 * Pairs from a file: NDJSON (one {anonymousId, accountId, observedAt?} per line) or, for a name
 * ending in .csv, CSV with a header naming anonymousId, accountId and optionally observedAt
 * (snake_case accepted). Blank lines are skipped; a bad line stops the run before anything is sent.
 */
export function parsePairs(text: string, name: string): AliasPair[] {
  const lines = text.split(/\r?\n/);
  const pairs: AliasPair[] = [];
  const csv = /\.csv$/i.test(name);
  let cols: Record<"anonymousId" | "accountId" | "observedAt", number> | undefined;
  lines.forEach((raw, i) => {
    const n = i + 1;
    if (!raw.trim()) return;
    if (csv) {
      const c = cells(raw);
      if (!cols) {
        const at = (k: string) => c.findIndex((h) => norm(h) === norm(k));
        cols = {
          anonymousId: at("anonymousId"),
          accountId: at("accountId"),
          observedAt: at("observedAt"),
        };
        if (cols.anonymousId < 0 || cols.accountId < 0)
          throw bad(n, "the CSV header must name anonymousId and accountId");
        return;
      }
      const p: AliasPair = {
        anonymousId: c[cols.anonymousId] ?? "",
        accountId: c[cols.accountId] ?? "",
      };
      const at = cols.observedAt >= 0 ? c[cols.observedAt] : "";
      if (at) p.observedAt = at;
      pairs.push(check(p, n));
      return;
    }
    let j: unknown;
    try {
      j = JSON.parse(raw);
    } catch {
      throw bad(n, "not JSON");
    }
    if (!j || typeof j !== "object" || Array.isArray(j)) throw bad(n, "not a JSON object");
    const o = j as Record<string, unknown>;
    const p: AliasPair = {
      anonymousId: String(o.anonymousId ?? ""),
      accountId: String(o.accountId ?? ""),
    };
    if (typeof o.observedAt === "string" && o.observedAt) p.observedAt = o.observedAt;
    pairs.push(check(p, n));
  });
  if (!pairs.length) throw new CliError("no pairs in the file", EXIT.USAGE);
  return pairs;
}

function check(p: AliasPair, line: number): AliasPair {
  if (!p.anonymousId || !p.accountId || p.anonymousId.length > 256 || p.accountId.length > 256)
    throw bad(line, "anonymousId and accountId are 1 to 256 characters");
  if (p.observedAt && Number.isNaN(Date.parse(p.observedAt)))
    throw bad(line, "observedAt must be an ISO 8601 time");
  return p;
}

export interface AliasRun {
  dryRun: boolean;
  pairs: number;
  counts: Record<(typeof STATUSES)[number], number>;
  /** The pairs that were not merged, linked or already linked, with the reason. */
  problems: {
    pair: number;
    anonymousId: string;
    accountId: string;
    status: string;
    code?: string;
    message?: string;
  }[];
}

/** Sends the pairs in chunks of 1000 and joins the answers; `pair` counts over the whole file. */
export async function aliasFile(
  c: Client,
  file: string,
  dryRun: boolean,
  read: (f: string) => string = (f) => readFileSync(f, "utf8"),
): Promise<AliasRun> {
  const pairs = parsePairs(read(file), file);
  const out: AliasRun = {
    dryRun,
    pairs: pairs.length,
    counts: { merged: 0, linked: 0, noop: 0, denied: 0, conflict: 0, frozen: 0, invalid: 0 },
    problems: [],
  };
  for (let i = 0; i < pairs.length; i += ALIAS_CHUNK) {
    const chunk = pairs.slice(i, i + ALIAS_CHUNK);
    const r = (await c.edge("POST", "v1/alias/batch", {
      body: { pairs: chunk, ...(dryRun ? { dryRun: true } : {}) },
    })) as {
      results: { index: number; status: string; error?: { code?: string; message?: string } }[];
    };
    for (const row of r.results) {
      if (row.status in out.counts) out.counts[row.status as keyof AliasRun["counts"]]++;
      if (["merged", "linked", "noop"].includes(row.status)) continue;
      const p = chunk[row.index];
      out.problems.push({
        pair: i + row.index + 1,
        anonymousId: p?.anonymousId ?? "",
        accountId: p?.accountId ?? "",
        status: row.status,
        ...(row.error?.code ? { code: row.error.code } : {}),
        ...(row.error?.message ? { message: row.error.message } : {}),
      });
    }
  }
  return out;
}
