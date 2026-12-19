import { readFile } from "node:fs/promises";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const ACCOUNT_IMPORT_HELP = `bivrotha account import --from <connection>/<prefix> [--config-only] [--wait] [--timeout seconds]
bivrotha account import --from https://…/manifest.json [--config-only] [--wait]
bivrotha account import --export-file=<export.json> [--config-only] [--wait]
bivrotha account imports list
bivrotha account imports get <id>
bivrotha account imports cancel <id>
  Load an account export (format bivrotha.account-export.v2) into this organisation, which must be
  empty (no properties): a restore after a loss, a move to another region or deployment. --from
  names the bucket connection (its id or name, an s3, gcs or azure warehouse connection) and the
  path of the export in it, <prefix>/<exportId>, or the https URL of its manifest.json (the parts
  are read next to it). --export-file=<file> takes the JSON of GET /account/exports/{id} saved to a
  file: an export kept in the platform bucket, with its manifestUrl and a url per part (valid for
  an hour). --config-only loads what was set up (properties, schemas, audiences, flags, journeys,
  destinations, connectors, warehouse connections, roles) and no events, profiles or consent data.
  Every checksum is verified before a row is written; the load is one transaction, so a failed or
  cancelled import leaves the organisation empty. --wait follows it and prints what to create
  again: API keys, webhook and connector secrets and warehouse credentials are never exported.
  Exit codes of --wait: 0 done, 1 failed or cancelled, 6 still running at the timeout.
  Needs the org.manage permission.
  Also available as \`bivrotha account-import\` and \`bivrotha account-imports\`.`;

type Needs = { table: string; columns: string[]; rows: number };
type Import = { id: string; status: string; error?: string | null; needsCredentials?: Needs[] };
const done = (x: Import) => x.status !== "queued" && x.status !== "running";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const enc = encodeURIComponent;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function seconds(e: Env, flag: string, dflt: number): number {
  const v = str(e.args, flag);
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw usage(`${flag} <seconds>`);
  return n;
}

/** The id of a connection given by id or by name. */
async function connectionId(e: Env, ref: string): Promise<string> {
  if (UUID.test(ref)) return ref;
  const list = (await client(e.ctx(), e.fetch).mgmt("GET", "warehouse/connections")) as
    | { id: string; name: string }[]
    | { items?: { id: string; name: string }[] };
  const items = Array.isArray(list) ? list : (list.items ?? []);
  const hit = items.filter((c) => c.name === ref);
  if (hit.length !== 1 || !hit[0])
    throw new CliError(
      hit.length
        ? `${hit.length} connections are named ${ref}: use the id`
        : `no connection named ${ref}`,
      EXIT.NOT_FOUND,
    );
  return hit[0].id;
}

/** The body of POST /account/imports from the flags. */
async function body(e: Env): Promise<Record<string, unknown>> {
  const a = e.args;
  const b: Record<string, unknown> = {};
  const file = str(a, "--export-file");
  const from = str(a, "--from");
  if (file !== undefined) {
    if (from !== undefined) throw usage("--from or --export-file, not both");
    const x = JSON.parse(await readFile(file, "utf8")) as {
      manifestUrl?: string;
      parts?: { name: string; url?: string }[];
    };
    if (!x.manifestUrl)
      throw new CliError(
        `${file} has no manifestUrl: save GET /account/exports/{id} of an export kept in the platform bucket`,
      );
    b.manifestUrl = x.manifestUrl;
    b.partUrls = Object.fromEntries(
      (x.parts ?? []).filter((p) => p.url).map((p) => [p.name, p.url]),
    );
  } else if (from !== undefined && /^https:\/\//i.test(from)) {
    b.manifestUrl = from;
  } else if (from !== undefined) {
    const i = from.indexOf("/");
    if (i < 1 || i === from.length - 1) throw usage("--from <connection>/<prefix>");
    b.connectionId = await connectionId(e, from.slice(0, i));
    b.prefix = from.slice(i + 1).replace(/\/+$/, "");
  } else throw usage("--from <connection>/<prefix> | <manifest url> | --export-file=<file>");
  if (has(a, "--config-only")) b.mode = { scope: "config" };
  return b;
}

/**
 * `account import` and `account imports list|get|cancel`: `sub` is the word that selected it and
 * `rest` the positional words after it.
 */
export async function accountImport(
  e: Env,
  sub: "import" | "imports",
  rest: string[],
): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  if (sub === "imports") {
    const what = rest[0] ?? "list";
    if (what === "list" || what === "ls")
      return c.mgmt("GET", "account/imports", { query: { limit: str(a, "--limit") } });
    const id = rest[1];
    if (!id) throw usage(`bivrotha account imports ${what} <id>`);
    if (what === "get" || what === "show") return c.mgmt("GET", `account/imports/${enc(id)}`);
    if (what === "cancel" || what === "rm") return c.mgmt("DELETE", `account/imports/${enc(id)}`);
    throw usage(ACCOUNT_IMPORT_HELP);
  }
  let x = (await c.mgmt("POST", "account/imports", { body: await body(e) })) as Import;
  if (!has(a, "--wait")) return x;
  const timeout = seconds(e, "--timeout", 3600);
  const interval = seconds(e, "--interval", 5) * 1000;
  const until = Date.now() + timeout * 1000;
  while (!done(x)) {
    const left = until - Date.now();
    if (left <= 0)
      throw new CliError(
        `import ${x.id} is still ${x.status} after ${timeout} s (it keeps running)`,
        EXIT.UNAVAILABLE,
      );
    await sleep(Math.min(interval, left));
    x = (await c.mgmt("GET", `account/imports/${enc(x.id)}`)) as Import;
  }
  if (x.status !== "done")
    throw new CliError(`import ${x.id} ${x.status}${x.error ? `: ${x.error}` : ""}`);
  for (const n of x.needsCredentials ?? [])
    e.io.err(`create again: ${n.table} (${n.columns.join(", ")}): ${n.rows} row(s)`);
  return x;
}

const word = (e: Env): string => e.args.pos[0] ?? "";

export const command: Command = {
  names: ["account-import", "account-imports"],
  run: (e) =>
    word(e) === "account-imports"
      ? accountImport(e, "imports", e.args.pos.slice(1))
      : accountImport(e, "import", e.args.pos.slice(1)),
  summary: "account-import: load an account export into an empty organisation",
  help: { "account-import": ACCOUNT_IMPORT_HELP, "account-imports": ACCOUNT_IMPORT_HELP },
  complete: { "account-imports": ["list", "get", "cancel"] },
};
