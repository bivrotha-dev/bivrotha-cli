import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, errorText, exitFor, pin } from "../http.ts";
import type { Env } from "./env.ts";

export const IMPORTS_HELP = `bivrotha imports create (--url <https-url> | --file <path>) --format csv|ndjson [--map mapping.json]
                         [--name label] [--effects profile_only|none|all] [--dry-run] [--wait]
bivrotha imports upload <id> --file <path>
bivrotha imports get <id>        bivrotha imports list [--status s] [--limit n] [--cursor c]
bivrotha imports cancel <id>     bivrotha imports resume <id>
bivrotha imports name <id> <label>     bivrotha imports delete <id> [--dry-run]
bivrotha imports rejected <id> [--out file]
  Imports a CSV or NDJSON file of history as events (EV-96). With --url (alias --source) the service fetches the https
  file (a signed link works, .gz is inflated); with --file the CLI sends the file in chunks of 1,000 rows
  to the edge (needs BIVROTHA_PROPERTY_ID and BIVROTHA_API_KEY, a server credential). A CSV needs
  --map, a JSON file: {"eventName":"order_completed","subjectColumn":"customer_id","timeColumn":"created_at",
  "purposes":["analytics"],"attributes":{"total":"value"}} (or eventNameColumn instead of eventName).
  Nothing is sent downstream by default (--effects profile_only). --dry-run checks every row and stores
  nothing. The server keeps the run's cursor: if a send stops, run 'imports upload <id> --file <path>'
  again and it continues after the last row handled. 'imports resume' continues a failed or cancelled run of --url
  (its link is kept for 7 days). A file send also keeps a note of its progress in <config dir>/imports/<id>.json
  (the file, the last row sent), removed when the run completes; the run's cursor on the server is what a new
  send continues from, so the note never makes a row go twice.
  --wait polls until the run ends (exit 0 completed, 1 failed or cancelled).
  'imports list' also shows the runs a 'events import --backfill' request opened (mode request); 'imports name' sets
  a run's label. 'imports delete' undoes a run (EV-97): it stops it when open and deletes the events it stored
  (restorable for 7 days); --dry-run counts them first. A run of more than 50,000 events is deleted by a job:
  the answer carries its jobId (bivrotha jobs get <id>).`;

/** Rows per chunk; the edge refuses more. */
export const CHUNK_ROWS = 1000;
/** Bytes per chunk before it is sent (the edge takes 5 MiB). */
const CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_RETRIES = 10;

/**
 * Splits a file into physical records: a line ending inside a quoted CSV field does not end the record.
 * NDJSON never has such lines (the quote count of a JSON line is even or the line is broken anyway).
 */
export function records(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (const line of text.split(/\r?\n/)) {
    cur = cur ? `${cur}\n${line}` : line;
    if (((cur.match(/"/g) ?? []).length & 1) === 0) {
      if (cur.trim()) out.push(cur);
      cur = "";
    }
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** The chunks of a file: for a CSV the first one starts with the header; `skip` data rows are left out. */
export function chunks(
  text: string,
  format: string,
  skip: number,
): { offset: number; rows: number; body: string }[] {
  const recs = records(text);
  const header = format === "csv" ? recs.shift() : undefined;
  if (format === "csv" && header === undefined) return [];
  const out: { offset: number; rows: number; body: string }[] = [];
  for (let i = skip; i < recs.length; ) {
    const take: string[] = [];
    let bytes = 0;
    while (i + take.length < recs.length && take.length < CHUNK_ROWS && bytes < CHUNK_BYTES) {
      const r = recs[i + take.length] as string;
      take.push(r);
      bytes += r.length + 1;
    }
    const lines = i === 0 && header !== undefined ? [header, ...take] : take;
    out.push({ offset: i, rows: take.length, body: `${lines.join("\n")}\n` });
    i += take.length;
  }
  // a CSV with a header and no rows still needs the header to reach the run
  if (!out.length && header !== undefined && skip === 0)
    out.push({ offset: 0, rows: 0, body: `${header}\n` });
  return out;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface Totals {
  read: number;
  accepted: number;
  duplicate: number;
  quarantined: number;
  rejected: number;
  anonymous: number;
  skipped: number;
}

const readFile = (path: string): string => {
  const b = readFileSync(path);
  return (path.endsWith(".gz") ? gunzipSync(b) : b).toString("utf8");
};

/** EV-96: a note of how far a file send got, `<config dir>/imports/<id>.json`; best effort, read by no one. */
function checkpoint(e: Env, id: string, note: { file: string; cursorRow: number }): void {
  try {
    const dir = join(e.dir, "imports");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(dir, `${id}.json`),
      JSON.stringify({ importId: id, ...note, updatedAt: new Date().toISOString() }),
      { mode: 0o600 },
    );
  } catch {
    // the server's cursor is the checkpoint; a note that cannot be written changes nothing
  }
}

/**
 * Sends a file to an upload run chunk by chunk and closes the run. Continues after the run's own cursor, so
 * running it again after a failure sends nothing twice. A 429 waits for Retry-After and sends the chunk again.
 */
export async function upload(
  e: Env,
  id: string,
  path: string,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<{ importId: string; sent: number; totals: Totals }> {
  const ctx = e.ctx();
  if (!ctx.apiKey || !ctx.property)
    throw new CliError(
      "sending a file needs BIVROTHA_PROPERTY_ID (or --property) and BIVROTHA_API_KEY (a bvk_ server secret)",
      EXIT.AUTH,
    );
  const c = client(ctx, e.fetch);
  const run = (await c.mgmt("GET", `imports/${encodeURIComponent(id)}`)) as {
    status: string;
    format: string;
    cursorRow: number;
    propertyId: string;
  };
  if (run.status !== "running")
    throw new CliError(
      `import ${id} is ${run.status}: only a running upload run takes rows`,
      EXIT.INVALID,
    );
  if (run.propertyId !== ctx.property)
    throw new CliError(
      `import ${id} writes to property ${run.propertyId}, but the credential is for ${ctx.property}`,
      EXIT.INVALID,
    );
  const totals: Totals = {
    read: 0,
    accepted: 0,
    duplicate: 0,
    quarantined: 0,
    rejected: 0,
    anonymous: 0,
    skipped: 0,
  };
  const base = `${ctx.edgeUrl}/v1/imports/${encodeURIComponent(id)}`;
  const headers = {
    "x-bivrotha-property": ctx.property,
    "x-bivrotha-secret": ctx.apiKey,
    "user-agent": "bivrotha-cli",
    ...pin(ctx),
  };
  const send = async (
    url: string,
    body: string | undefined,
    type: string,
  ): Promise<Record<string, unknown>> => {
    for (let n = 0; ; n++) {
      const r = await e.fetch(url, {
        method: "POST",
        headers: { ...headers, "content-type": type },
        ...(body === undefined ? {} : { body }),
      });
      const text = await r.text();
      if (r.ok) return JSON.parse(text) as Record<string, unknown>;
      if ((r.status === 429 || r.status === 503) && n < MAX_RETRIES) {
        const after = Number(r.headers.get("retry-after"));
        e.io.err(`waiting ${Number.isFinite(after) && after > 0 ? after : 1}s (${r.status})\n`);
        await wait((Number.isFinite(after) && after > 0 ? after : 1) * 1000);
        continue;
      }
      throw new CliError(`POST ${url}: ${errorText(r.status, text)}`, exitFor(r.status));
    }
  };
  const type = run.format === "csv" ? "text/csv" : "application/x-ndjson";
  let sent = 0;
  for (const ch of chunks(readFile(path), run.format, run.cursorRow)) {
    const out = await send(`${base}/rows?offset=${ch.offset}`, ch.body, type);
    for (const k of Object.keys(totals) as (keyof Totals)[]) totals[k] += Number(out[k] ?? 0);
    sent += ch.rows;
    e.io.err(`rows ${ch.offset + 1}-${ch.offset + ch.rows} sent\n`);
    checkpoint(e, id, { file: path, cursorRow: Number(out.cursorRow ?? ch.offset + ch.rows) });
  }
  await send(`${base}/complete`, undefined, "application/json");
  rmSync(join(e.dir, "imports", `${id}.json`), { force: true });
  return { importId: id, sent, totals };
}

async function waitFor(
  e: Env,
  id: string,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<unknown> {
  const c = client(e.ctx(), e.fetch);
  for (;;) {
    const r = (await c.mgmt("GET", `imports/${encodeURIComponent(id)}`)) as {
      status: string;
      error?: string | null;
    };
    if (r.status === "completed") return r;
    if (r.status === "failed" || r.status === "cancelled")
      throw new CliError(`import ${id} ${r.status}${r.error ? `: ${r.error}` : ""}`);
    await wait(2000);
  }
}

/** The body of `imports create` from its flags. */
export function createBody(e: Env): Record<string, unknown> {
  const a = e.args;
  const ctx = e.ctx();
  const source = str(a, "--url") ?? str(a, "--source");
  const file = str(a, "--file");
  if (!source === !file) throw usage(IMPORTS_HELP);
  const format =
    str(a, "--format") ?? (/\.csv(\.gz)?$/i.test(source ?? file ?? "") ? "csv" : "ndjson");
  if (format !== "csv" && format !== "ndjson") throw usage("--format csv|ndjson");
  const map = str(a, "--map");
  const mapping = map ? (JSON.parse(readFileSync(map, "utf8")) as unknown) : undefined;
  if (format === "csv" && !mapping) throw usage("a csv needs --map mapping.json\n" + IMPORTS_HELP);
  if (!ctx.property)
    throw new CliError(
      "--property (or BIVROTHA_PROPERTY_ID) names the property to import into",
      EXIT.USAGE,
    );
  const label = str(a, "--name");
  const effects = str(a, "--effects");
  return {
    propertyId: ctx.property,
    ...(source ? { url: source } : { upload: true }),
    format,
    ...(mapping ? { mapping } : {}),
    ...(label ? { label } : {}),
    ...(effects ? { effects } : {}),
    dryRun: has(a, "--dry-run"),
  };
}

export async function imports(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = a.pos[1] ?? "list";
  // --dry-run belongs to the run (checks rows, stores nothing); it is not the request-level dry run
  const c = client({ ...e.ctx(), dryRun: false }, e.fetch);
  const idOf = (what: string) => encodeURIComponent(need(a, 2, `bivrotha imports ${what} <id>`));
  if (sub === "create") {
    const created = (await c.mgmt("POST", "imports", { body: createBody(e) })) as {
      id: string;
      mode: string;
    };
    if (created.mode === "upload") {
      const file = str(a, "--file") as string;
      try {
        const up = await upload(e, created.id, file);
        return has(a, "--wait") ? { ...up, run: await waitFor(e, created.id) } : up;
      } catch (err) {
        e.io.err(
          `the run ${created.id} stays open: continue with 'bivrotha imports upload ${created.id} --file ${file}'\n`,
        );
        throw err;
      }
    }
    return has(a, "--wait") ? waitFor(e, created.id) : created;
  }
  if (sub === "upload") {
    const file = str(a, "--file");
    if (!file) throw usage("bivrotha imports upload <id> --file <path>");
    return upload(e, need(a, 2, "bivrotha imports upload <id> --file <path>"), file);
  }
  if (sub === "get" || sub === "show") return c.mgmt("GET", `imports/${idOf("get")}`);
  if (sub === "list" || sub === "ls")
    return c.mgmt("GET", "imports", {
      query: {
        status: str(a, "--status"),
        propertyId: str(a, "--property"),
        limit: str(a, "--limit"),
        cursor: str(a, "--cursor"),
      },
    });
  if (sub === "cancel") return c.mgmt("POST", `imports/${idOf("cancel")}/cancel`);
  if (sub === "resume") return c.mgmt("POST", `imports/${idOf("resume")}/resume`);
  if (sub === "name") {
    const label = a.pos[3];
    if (label === undefined)
      throw usage("bivrotha imports name <id> <label>  (an empty label clears it)");
    return c.mgmt("PATCH", `imports/${idOf("name")}`, {
      body: { label: label === "" ? null : label },
    });
  }
  if (sub === "delete") {
    const id = idOf("delete");
    const dry = has(a, "--dry-run");
    if (!dry) {
      const n = (await c.mgmt("DELETE", `imports/${id}`, { query: { dryRun: "1" } })) as {
        matched?: number;
      };
      e.io.err(`${n.matched ?? 0} events match; deleting them\n`);
    }
    return c.mgmt("DELETE", `imports/${id}`, { query: dry ? { dryRun: "1" } : {} });
  }
  if (sub === "rejected") {
    const ctx = e.ctx();
    const id = idOf("rejected");
    const r = await e.fetch(
      `${ctx.apiUrl}/api/v1/imports/${id}/rejected${ctx.org ? `?orgId=${encodeURIComponent(ctx.org)}` : ""}`,
      {
        headers: {
          authorization: `Bearer ${ctx.token ?? ""}`,
          "user-agent": "bivrotha-cli",
          ...pin(ctx),
        },
      },
    );
    const text = await r.text();
    if (!r.ok)
      throw new CliError(
        `GET imports/${id}/rejected: ${errorText(r.status, text)}`,
        exitFor(r.status),
      );
    const out = str(a, "--out");
    if (out) {
      writeFileSync(out, text);
      return { written: out, rows: text ? text.trimEnd().split("\n").length : 0 };
    }
    e.io.out(text);
    return 0;
  }
  throw usage(IMPORTS_HELP);
}

export const command: Command = {
  names: ["imports"],
  run: imports,
  summary:
    "imports create|upload|get|list|cancel|resume|rejected|name|delete: import a CSV or NDJSON file of history",
  help: { imports: IMPORTS_HELP },
  complete: {
    imports: ["create", "upload", "get", "list", "cancel", "resume", "rejected", "name", "delete"],
  },
};
