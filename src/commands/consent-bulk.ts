import { readFileSync, writeFileSync } from "node:fs";
import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import { client } from "../http.ts";
import { parseCsv } from "../import/vendors.ts";
import type { Env } from "./env.ts";

/** Rows of one POST /v1/consent/batch and subjects of one POST /v1/consent/lookup (the edge's limit). */
export const CHUNK = 1000;
/** Times a request answered 429, or a row refused for a reason that goes away, is sent again. */
const RETRIES = 3;
const RETRYABLE = new Set(["queue_unavailable", "rate_limited"]);

export const IMPORT_USE = `bivrotha consent import <file.ndjson|file.csv> [--dry-run] [--out rejected.ndjson]
bivrotha consent import --url <https url> [--format ndjson|csv] [--property <id>] [--dry-run] [--wait]
  Writes consent rows (subject, grant, deny, noticeVersion, region, collectedAt, source, id, ...).
  A local file is sent in requests of 1,000 rows to POST /v1/consent/batch with a progress line;
  rows refused are written to --out (default <file>.rejected.ndjson) with their line, code and field.
  --url starts a consent import job on the service (an https file, a signed link works) at 500 rows
  a second; --wait follows it until it ends and exits non-zero when it fails or is cancelled.
  In a CSV, grant and deny hold purposes separated by | ; or ,. --dry-run checks every row and stores nothing.`;
export const LOOKUP_USE =
  "bivrotha consent lookup <subject> [<subject> ...] | --file ids.txt [--region CA-QC]\n  What many people have agreed to: one line per person, 1,000 to a request, in the order asked.";
export const PROOF_USE =
  "bivrotha consent proof <subject> [--property <id>] [--out proof.json] [--verify [--keys <url|file>]]\n  The signed proof of one person's consent history. --out writes the document; --verify checks the signature offline against the published evidence keys.";

const KEYS_URL = "https://bivrotha.com/.well-known/bivrotha-evidence-keys.json";

/** A row of a file with its line number in the file (the first data row of a CSV is line 1). */
export interface FileRow {
  line: number;
  row: Record<string, unknown>;
}

/** The camelCase name of a CSV column (parseCsv lower-cases headers). */
const COLUMN: Record<string, string> = {
  noticeversion: "noticeVersion",
  bannervariant: "bannerVariant",
  collectedat: "collectedAt",
  noticehash: "noticeHash",
  noticetext: "noticeText",
};
const LISTS = new Set(["grant", "deny"]);

const list = (v: unknown): string[] =>
  String(v ?? "")
    .split(/[|;,]/)
    .map((s) => s.trim())
    .filter(Boolean);

/** The rows of an NDJSON or CSV file. A line that is not a JSON object is a CliError naming the line. */
export function readRows(text: string, format: "ndjson" | "csv"): FileRow[] {
  if (format === "csv")
    return parseCsv(text).map((rec, i) => {
      const row: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec)) {
        if (v === "") continue;
        row[COLUMN[k] ?? k] = LISTS.has(k) ? list(v) : v;
      }
      return { line: i + 1, row };
    });
  const out: FileRow[] = [];
  text.split("\n").forEach((raw, i) => {
    const l = raw.trim();
    if (!l) return;
    let row: unknown;
    try {
      row = JSON.parse(l);
    } catch {
      throw new CliError(`line ${i + 1} is not JSON`, EXIT.INVALID);
    }
    if (row === null || typeof row !== "object" || Array.isArray(row))
      throw new CliError(`line ${i + 1} is not a JSON object`, EXIT.INVALID);
    out.push({ line: i + 1, row: row as Record<string, unknown> });
  });
  return out;
}

/** `ndjson` or `csv` from a name or URL (a trailing .gz is ignored), or from --format. */
export function formatOf(name: string, flag?: string): "ndjson" | "csv" {
  const ext = (
    flag ??
    name.split("?")[0]?.toLowerCase().replace(/\.gz$/, "").split(".").pop() ??
    ""
  ).toLowerCase();
  if (ext === "csv") return "csv";
  if (["ndjson", "jsonl", "json", "txt"].includes(ext)) return "ndjson";
  throw usage(`cannot tell the format of ${name}: pass --format ndjson|csv`);
}

/** Splits into arrays of at most `size` (1 to 1,000). */
export function chunk<T>(items: readonly T[], size = CHUNK): T[][] {
  const n = Math.min(Math.max(1, Math.floor(size)), CHUNK);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

/** One answer row of POST /v1/consent/batch. */
interface RowAnswer {
  index: number;
  status: "accepted" | "rejected";
  code?: string;
  fields?: { path?: string; rule?: string }[];
}
interface BatchAnswer {
  accepted: number;
  rejected: number;
  rows: RowAnswer[];
}
export interface Rejected {
  line: number;
  code: string;
  field: string | null;
  row: Record<string, unknown>;
}

const sleepFor = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Sends `rows` in requests of at most 1,000 through `post` and puts the answers together. A request
 * answered 429 (a CliError with retryAfter) is waited out and sent again; a row refused for a reason
 * that goes away (queue_unavailable, rate_limited) is sent again in the next request, up to RETRIES
 * times. Every other refusal is returned in `rejected` with the line of the row.
 */
export async function sendRows(
  rows: readonly FileRow[],
  post: (rows: Record<string, unknown>[]) => Promise<BatchAnswer>,
  o: {
    sleep?: (ms: number) => Promise<void>;
    progress?: (done: number, accepted: number, rejected: number) => void;
  } = {},
): Promise<{ accepted: number; rejected: Rejected[] }> {
  const sleep = o.sleep ?? sleepFor;
  const rejected: Rejected[] = [];
  let accepted = 0;
  let done = 0;
  for (const part of chunk(rows)) {
    let todo = part;
    for (let attempt = 0; todo.length; attempt++) {
      let answer: BatchAnswer | undefined;
      for (let wait = 0; !answer; wait++) {
        try {
          answer = await post(todo.map((t) => t.row));
        } catch (err) {
          if (
            !(err instanceof CliError) ||
            err.code !== EXIT.UNAVAILABLE ||
            err.retryAfter === undefined ||
            wait >= RETRIES * 3
          )
            throw err;
          await sleep(err.retryAfter * 1000);
        }
      }
      const again: FileRow[] = [];
      for (const r of answer.rows) {
        const t = todo[r.index];
        if (!t) continue;
        if (r.status === "accepted") accepted++;
        else if (RETRYABLE.has(r.code ?? "") && attempt < RETRIES) again.push(t);
        else
          rejected.push({
            line: t.line,
            code: r.code ?? "rejected",
            field: r.fields?.[0]?.path ?? null,
            row: t.row,
          });
      }
      todo = again;
      if (todo.length) await sleep(1000 * 2 ** attempt);
    }
    done += part.length;
    o.progress?.(done, accepted, rejected.length);
  }
  rejected.sort((a, b) => a.line - b.line);
  return { accepted, rejected };
}

interface Job {
  id: string;
  status: string;
  rows?: { read: number; accepted: number; rejected: number };
  error?: string | null;
}

/** `consent import`: a local file in chunks, or a job for an https file. */
export async function consentImport(e: Env, interval = 2000): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const url = str(a, "--url");
  const dry = e.ctx().dryRun === true || has(a, "--dry-run");
  if (url) {
    const property = str(a, "--property") ?? e.ctx().property;
    if (!property)
      throw usage(`--url needs --property <id> (or BIVROTHA_PROPERTY_ID)\n${IMPORT_USE}`);
    const run = (await c.mgmt("POST", "imports", {
      body: {
        kind: "consent",
        propertyId: property,
        url,
        format: formatOf(url, str(a, "--format")),
        dryRun: dry,
        label: "cli",
      },
    })) as Job;
    if (!has(a, "--wait")) return run;
    let j = run;
    while (j.status === "queued" || j.status === "running") {
      await sleepFor(interval);
      j = (await c.mgmt("GET", `imports/${encodeURIComponent(run.id)}`)) as Job;
      e.io.err(
        `consent import ${j.id}: ${j.status}, ${j.rows?.read ?? 0} rows read, ${j.rows?.rejected ?? 0} rejected\n`,
      );
    }
    if (j.status !== "completed")
      throw new CliError(`consent import ${j.id} ${j.status}${j.error ? `: ${j.error}` : ""}`);
    return j;
  }
  const file = need(a, 2, IMPORT_USE);
  const rows = readRows(readFileSync(file, "utf8"), formatOf(file, str(a, "--format")));
  if (!rows.length) throw new CliError(`${file} has no rows`, EXIT.INVALID);
  const r = await sendRows(
    rows,
    (batch) =>
      c.edge("POST", "v1/consent/batch", {
        query: dry ? { dryRun: "1" } : {},
        body: { rows: batch },
      }) as Promise<BatchAnswer>,
    {
      progress: (d, ok, bad) =>
        e.io.err(`consent import: ${d}/${rows.length} rows, ${ok} accepted, ${bad} rejected\n`),
    },
  );
  const out = str(a, "--out") ?? `${file}.rejected.ndjson`;
  if (r.rejected.length)
    writeFileSync(out, `${r.rejected.map((x) => JSON.stringify(x)).join("\n")}\n`);
  const result = {
    file,
    rows: rows.length,
    accepted: r.accepted,
    rejected: r.rejected.length,
    dryRun: dry,
    ...(r.rejected.length ? { rejectedFile: out } : {}),
  };
  if (r.rejected.length) {
    e.io.out(`${JSON.stringify(result, null, 2)}\n`);
    throw new CliError(`${r.rejected.length} rows were rejected: see ${out}`, EXIT.INVALID);
  }
  return result;
}

/** `consent lookup`: the subjects named or listed in --file (one per line), 1,000 to a request. */
export async function consentLookup(e: Env): Promise<unknown> {
  const a = e.args;
  const file = str(a, "--file");
  const subjects = file
    ? readFileSync(file, "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
    : a.pos.slice(2);
  if (!subjects.length) throw usage(LOOKUP_USE);
  const region = str(a, "--region");
  const c = client(e.ctx(), e.fetch);
  const results: unknown[] = [];
  for (const part of chunk(subjects)) {
    const r = (await c.edge("POST", "v1/consent/lookup", {
      body: { subjects: part, ...(region ? { region } : {}) },
    })) as { results: unknown[] };
    results.push(...r.results);
  }
  return results;
}

const b64 = (s: string): Uint8Array => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
};
const same = (x: unknown, y: unknown): boolean => {
  if (x === null || typeof x !== "object" || y === null || typeof y !== "object") return x === y;
  const kx = Object.keys(x);
  return (
    Array.isArray(x) === Array.isArray(y) &&
    kx.length === Object.keys(y).length &&
    kx.every((k) => k in y && same((x as never)[k], (y as never)[k]))
  );
};

export interface ProofEnvelope {
  format?: string;
  kid?: string;
  alg?: string;
  signed?: string;
  signature?: string;
  body?: { generatedAt?: string; history?: unknown[]; subjectHash?: string; auditHead?: unknown };
}
export type ProofVerdict =
  | { ok: true; kid: string; generatedAt: string; changes: number; subjectHash: string }
  | { ok: false; reason: string };

/** Offline check of a `bivrotha.consent-proof.v1` envelope: Ed25519 over the exact bytes of `signed`, then `body` must be their parsed copy. */
export async function verifyProof(
  env: ProofEnvelope,
  keys: { keys?: { kid: string; x: string }[] },
): Promise<ProofVerdict> {
  const bad = (reason: string): ProofVerdict => ({ ok: false, reason });
  if (!env || typeof env.signed !== "string" || !env.signature || !env.body)
    return bad("not a consent proof");
  if (env.format !== "bivrotha.consent-proof.v1") return bad("unsupported format");
  if (env.alg !== "ed25519") return bad("unsupported algorithm");
  const jwk = keys.keys?.find((k) => k.kid === env.kid);
  if (!jwk) return bad("unknown key");
  let ok = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "OKP", crv: "Ed25519", x: jwk.x },
      "Ed25519",
      false,
      ["verify"],
    );
    ok = await crypto.subtle.verify("Ed25519", key, b64(env.signature), b64(env.signed));
  } catch {
    return bad("signature mismatch");
  }
  if (!ok) return bad("signature mismatch");
  let parsed: ProofEnvelope["body"];
  try {
    parsed = JSON.parse(new TextDecoder().decode(b64(env.signed)));
  } catch {
    return bad("signed bytes are not JSON");
  }
  if (!same(parsed, env.body)) return bad("body differs from the signed bytes");
  return {
    ok: true,
    kid: env.kid as string,
    generatedAt: String(parsed?.generatedAt ?? ""),
    changes: Array.isArray(parsed?.history) ? parsed.history.length : 0,
    subjectHash: String(parsed?.subjectHash ?? ""),
  };
}

async function keysFrom(e: Env, src: string): Promise<{ keys?: { kid: string; x: string }[] }> {
  if (!/^https?:\/\//.test(src)) {
    try {
      return JSON.parse(readFileSync(src, "utf8"));
    } catch (err) {
      throw new CliError(
        `cannot read keys ${src}: ${err instanceof Error ? err.message : err}`,
        EXIT.USAGE,
      );
    }
  }
  const r = await e.fetch(src).catch((err: unknown) => {
    throw new CliError(
      `cannot fetch ${src}: ${err instanceof Error ? err.message : err}`,
      EXIT.UNAVAILABLE,
    );
  });
  if (!r.ok) throw new CliError(`cannot fetch ${src}: HTTP ${r.status}`, EXIT.UNAVAILABLE);
  return (await r.json()) as { keys?: { kid: string; x: string }[] };
}

/** `consent proof <subject>`: GET /consent/subject/proof; --out writes it, --verify checks it offline (exit 5 when it does not verify). */
export async function consentProof(e: Env): Promise<unknown> {
  const a: Args = e.args;
  const subject = need(a, 2, PROOF_USE);
  const proof = (await client(e.ctx(), e.fetch).mgmt("GET", "consent/subject/proof", {
    query: { subject, ...(str(a, "--property") ? { propertyId: str(a, "--property") } : {}) },
  })) as ProofEnvelope;
  const out = str(a, "--out");
  if (out) writeFileSync(out, `${JSON.stringify(proof, null, 2)}\n`);
  if (!has(a, "--verify")) return out ? { written: out } : proof;
  const v = await verifyProof(proof, await keysFrom(e, str(a, "--keys") ?? KEYS_URL));
  if (!v.ok) throw new CliError(`consent proof not valid: ${v.reason}`, EXIT.INVALID);
  e.io.out(
    `OK key ${v.kid} person ${v.subjectHash} ${v.changes} changes generated ${v.generatedAt}\n`,
  );
  return out ? { written: out, verified: true } : undefined;
}
