import { readFileSync, writeFileSync } from "node:fs";
import { CliError, EXIT, str, usage } from "../args.ts";
import { client } from "../http.ts";
import { parseCsv } from "../import/vendors.ts";
import { outputMode, render } from "../output.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha preferences import <file.ndjson|file.csv> [--source stated] [--actor import:legacy] [--set-at-column set_at] [--confidence 0.8]
  Writes preferences for many people (PUT /api/v1/profiles/preferences/batch), 1000 rows per call.
  ndjson: one row per line, {"subject","values":{key:value},"source"?,"confidence"?,"actor"?,"setAt"?}.
  csv: a "subject" column, optional "source", "confidence", "actor" and the set-at column, and one
  column per preference key; a cell is JSON when it parses as JSON (["M","L"], 3, true, null clears
  the key), else text; an empty cell leaves the key out.
  --source, --actor and --confidence are the defaults of rows that give none. Rows that fail are
  written to <file>.failed.ndjson with their error; the exit code is 1 when any row failed.`;

/** Rows per call: the route's limit. */
export const CHUNK = 1000;
const SOURCES = ["stated", "inferred", "network"];
const RESERVED = new Set(["subject", "source", "confidence", "actor"]);

export interface ImportRow {
  subject?: unknown;
  values?: unknown;
  source?: string;
  confidence?: number;
  actor?: string;
  setAt?: string;
  [k: string]: unknown;
}

interface Defaults {
  source?: string;
  actor?: string;
  confidence?: number;
  setAtColumn: string;
}

const cell = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

/** The batch rows of an ndjson or csv file's text; `csv` picks the csv reader. */
export function parseRows(text: string, csv: boolean, d: Defaults): ImportRow[] {
  const fill = (r: ImportRow): ImportRow => {
    const setAt = r[d.setAtColumn] ?? r.setAt;
    const { [d.setAtColumn]: _drop, ...rest } = r;
    return {
      ...rest,
      ...(d.source && r.source === undefined ? { source: d.source } : {}),
      ...(d.actor && r.actor === undefined ? { actor: d.actor } : {}),
      ...(d.confidence !== undefined && r.confidence === undefined
        ? { confidence: d.confidence }
        : {}),
      ...(setAt === undefined || setAt === "" ? {} : { setAt: String(setAt) }),
    };
  };
  if (csv) {
    return parseCsv(text).map((r) => {
      const values: Record<string, unknown> = {};
      const row: ImportRow = { subject: r.subject, values };
      for (const [k, v] of Object.entries(r)) {
        if (k === d.setAtColumn) row[k] = v;
        else if (k === "confidence") {
          if (v !== "") row.confidence = Number(v);
        } else if (RESERVED.has(k)) {
          if (v !== "") row[k] = v;
        } else if (v !== "") values[k] = cell(v);
      }
      return fill(row);
    });
  }
  return text
    .split("\n")
    .map((l, i) => ({ l: l.trim(), n: i + 1 }))
    .filter((x) => x.l)
    .map(({ l, n }) => {
      let r: unknown;
      try {
        r = JSON.parse(l);
      } catch {
        throw new CliError(`line ${n}: not JSON`, EXIT.INVALID);
      }
      if (!r || typeof r !== "object" || Array.isArray(r))
        throw new CliError(`line ${n}: a row must be a JSON object`, EXIT.INVALID);
      return fill(r as ImportRow);
    });
}

interface Result {
  index: number;
  status: "ok" | "error";
  changed: number;
  skipped: { key: string; reason: string }[];
  error?: unknown;
}

/**
 * `preferences import <file>` (PF-77): reads rows, sends them 1000 at a time, prints a summary per
 * chunk to stderr and writes the failed rows to `<file>.failed.ndjson`. Exit 1 when any row failed.
 */
export async function preferencesImport(e: Env): Promise<unknown> {
  const a = e.args;
  const file = a.pos[2];
  if (!file) throw usage(USE);
  const source = str(a, "--source");
  if (source && !SOURCES.includes(source)) throw usage("--source stated|inferred|network");
  const actor = str(a, "--actor");
  const conf = str(a, "--confidence");
  if (conf !== undefined && !(Number(conf) >= 0 && Number(conf) <= 1))
    throw usage("--confidence a number from 0 to 1");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    throw new CliError(`${file}: ${err instanceof Error ? err.message : err}`, EXIT.NOT_FOUND);
  }
  const rows = parseRows(text, /\.csv$/i.test(file), {
    ...(source ? { source } : {}),
    ...(actor ? { actor } : {}),
    ...(conf !== undefined ? { confidence: Number(conf) } : {}),
    setAtColumn: str(a, "--set-at-column") ?? "set_at",
  });
  if (!rows.length) throw new CliError(`${file}: no rows`, EXIT.INVALID);
  const c = client(e.ctx(), e.fetch);
  const query = c.ctx.property ? { property: c.ctx.property } : {};
  const failedRows: string[] = [];
  const total = { rows: rows.length, written: 0, failed: 0, changed: 0, skipped: 0 };
  const chunks = Math.ceil(rows.length / CHUNK);
  for (let n = 0; n < chunks; n++) {
    const part = rows.slice(n * CHUNK, (n + 1) * CHUNK);
    const res = (await c.mgmt("PUT", "profiles/preferences/batch", {
      query,
      body: { rows: part },
    })) as { results: Result[]; written: number; failed: number };
    for (const r of res.results) {
      total.changed += r.changed;
      total.skipped += r.skipped.length;
      if (r.status === "error")
        failedRows.push(JSON.stringify({ ...part[r.index], error: r.error }));
    }
    total.written += res.written;
    total.failed += res.failed;
    e.io.err(`chunk ${n + 1}/${chunks}: ${res.written} written, ${res.failed} failed\n`);
  }
  const failedFile = failedRows.length ? `${file}.failed.ndjson` : undefined;
  if (failedFile) writeFileSync(failedFile, `${failedRows.join("\n")}\n`);
  const summary = { ...total, ...(failedFile ? { failedFile } : {}) };
  if (!total.failed) return summary;
  e.io.out(render(summary, outputMode(a)));
  return EXIT.ERROR;
}
