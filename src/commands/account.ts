import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { accountImport } from "./account-import.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const ACCOUNT_HELP = `bivrotha account export [--scope=config|data|all] [--tables=a,b] [--since=<time>]
                         [--to <connection id> [--prefix=<path>]] [--schedule=<seconds>]
                         [--wait] [--out <dir>] [--timeout seconds] [--interval seconds]
                         [--approval=<id>]
bivrotha account export schema [--scope=...] [--tables=...]
bivrotha account exports list
bivrotha account exports get <id>
bivrotha account exports cancel <id>
  Export everything your organisation has stored. \`export\` queues a background export and prints
  it; --wait follows it until it is done. Without --to the files stay in the platform bucket for 7
  days: --out <dir> downloads each part, checks its sha256 and writes export.json (implies --wait).
  --to writes to your own bucket (an s3, gcs or azure warehouse connection), under --prefix.
  --scope=config exports what you set up, --scope=data what was collected; --since exports only
  rows changed on or after that time; --schedule repeats the export every <seconds> (3600..2592000).
  \`export schema\` lists the tables, columns and JSON Schema of an export without rows.
  Exit codes of --wait: 0 done, 1 failed, cancelled or a checksum differs, 6 still running at the timeout.
  Needs the data.export permission.`;

type Part = { name: string; table: string; sha256: string; url?: string };
type Export = { id: string; status: string; error?: string | null; parts?: Part[] };
const done = (x: Export) => x.status !== "queued" && x.status !== "running";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const enc = encodeURIComponent;

function seconds(e: Env, flag: string, dflt: number): number {
  const v = str(e.args, flag);
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw usage(`${flag} <seconds>`);
  return n;
}

/** The body of POST /account/exports from the flags. */
function body(e: Env): Record<string, unknown> {
  const a = e.args;
  const b: Record<string, unknown> = {};
  const scope = str(a, "--scope");
  if (scope) b.scope = scope;
  const tables = str(a, "--tables");
  if (tables)
    b.tables = tables
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
  const since = str(a, "--since");
  if (since) b.since = since;
  const to = str(a, "--to");
  if (to) b.connectionId = to;
  const prefix = str(a, "--prefix");
  if (prefix) b.prefix = prefix;
  const every = str(a, "--schedule");
  if (every !== undefined) {
    const n = Number(every);
    if (!Number.isInteger(n)) throw usage("--schedule=<seconds>");
    b.schedule = { intervalSeconds: n };
  }
  return b;
}

/** Downloads every part of a done export into dir and checks its sha256; writes export.json. */
async function download(e: Env, x: Export, dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const p of x.parts ?? []) {
    if (!p.url)
      throw new CliError(
        `part ${p.name} has no download link: the export was written to a bucket of yours`,
      );
    const r = await e.fetch(p.url);
    if (!r.ok) throw new CliError(`download ${p.name}: HTTP ${r.status}`, EXIT.UNAVAILABLE);
    const bytes = Buffer.from(await r.arrayBuffer());
    const sum = createHash("sha256").update(bytes).digest("hex");
    if (sum !== p.sha256)
      throw new CliError(`${p.name}: sha256 ${sum} is not the ${p.sha256} the export lists`);
    await writeFile(join(dir, p.name), bytes);
  }
  await writeFile(
    join(dir, "export.json"),
    `${JSON.stringify({ ...x, parts: x.parts?.map(({ url: _u, ...p }) => p) }, null, 2)}\n`,
  );
}

export async function account(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const [, sub, third] = a.pos;
  if (sub === "export" && third === "schema")
    return c.mgmt("GET", "account/export/schema", {
      query: { scope: str(a, "--scope"), tables: str(a, "--tables") },
    });
  if (sub === "exports") {
    const what = third ?? "list";
    if (what === "list" || what === "ls")
      return c.mgmt("GET", "account/exports", { query: { limit: str(a, "--limit") } });
    const id = need(a, 3, `bivrotha account exports ${what} <id>`);
    if (what === "get" || what === "show") return c.mgmt("GET", `account/exports/${enc(id)}`);
    if (what === "cancel" || what === "rm") return c.mgmt("DELETE", `account/exports/${enc(id)}`);
    throw usage(ACCOUNT_HELP);
  }
  if (sub === "import" || sub === "imports") return accountImport(e, sub, a.pos.slice(2));
  if (sub !== "export") throw usage(ACCOUNT_HELP);
  const out = str(a, "--out");
  if (out === undefined && has(a, "--out")) throw usage("--out <dir>");
  // CS-73: with `account.export` gated the org needs an approved request: --approval=<id>
  const approval = str(a, "--approval");
  let x = (await c.mgmt("POST", "account/exports", {
    body: body(e),
    ...(approval ? { headers: { "x-config-approval": approval } } : {}),
  })) as Export;
  if (!has(a, "--wait") && out === undefined) return x;
  const timeout = seconds(e, "--timeout", 3600);
  const interval = seconds(e, "--interval", 5) * 1000;
  const until = Date.now() + timeout * 1000;
  while (!done(x)) {
    const left = until - Date.now();
    if (left <= 0)
      throw new CliError(
        `export ${x.id} is still ${x.status} after ${timeout} s (it keeps running)`,
        EXIT.UNAVAILABLE,
      );
    await sleep(Math.min(interval, left));
    x = (await c.mgmt("GET", `account/exports/${enc(x.id)}`)) as Export;
  }
  if (x.status !== "done")
    throw new CliError(`export ${x.id} ${x.status}${x.error ? `: ${x.error}` : ""}`);
  if (out !== undefined) await download(e, x, out);
  return x;
}

export const command: Command = {
  names: ["account"],
  run: account,
  summary: "export: download everything your organisation has stored, to a bucket or a folder",
  help: { account: ACCOUNT_HELP },
  complete: { account: ["export", "exports", "import", "imports"] },
};
