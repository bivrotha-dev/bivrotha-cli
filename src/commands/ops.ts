import { writeFileSync } from "node:fs";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { type Client, client } from "../http.ts";
import { explicitMode, outputMode, streamLine } from "../output.ts";
import type { Env } from "./env.ts";
import { instant } from "./lookup.ts";

const REQUESTS_USE = `bivrotha requests get <requestId>
bivrotha requests list [--status error|ok] [--source api|edge] [--since 1h] [--limit 50]`;

const AUDIT_USE = `bivrotha audit list [--log admin|data] [--actor a] [--actor-type t] [--token-id id] [--request-id id] [--subject id] [--action x] [--target t] [--since 24h] [--until iso] [--limit n] [--cursor seq] [--all]
bivrotha audit actions [--log admin|data]
bivrotha audit tail [--actor a] [--action x] [--interval 2]
bivrotha audit export [--from 30d] [--to iso] [--out audit.ndjson]`;

const AUDIT_HELP = `${AUDIT_USE}
  list: the org's audit log, oldest first; --action takes an exact action or a prefix ending in "." (key.).
    --log data lists reads and decisions by the engine (who read which profile); --subject takes any
    subject id (email:a@b.co, account:42) and is hashed for you, the log never keeps it. --actor-type is
    user, service_account, agent, key, visitor, operator or system.
  actions: every action the log records, in which log, who writes it and what it means.
  tail: polls every 2 s and prints new rows; Ctrl-C to stop.
  export: tamper-evident NDJSON (one entry per line, then a chain_proof line) of the entries from --from
    up to (not including) --to. Without --out it goes to stdout.`;

const REQUESTS_HELP = `${REQUESTS_USE}
  Recent management API and edge requests of the org, newest first. get takes the x-request-id of a
  response or the request id in an error message; it exits 4 when no such request is found.`;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The body for --json/--output json|yaml, the rows of `list` for a table or CSV. */
function shown(e: Env, body: unknown, list: unknown[]): unknown {
  const mode = explicitMode(e.args);
  return mode && mode !== "table" && mode !== "csv" ? body : list;
}

const oneOf = (a: Env["args"], flag: string, values: string[]): string | undefined => {
  const v = str(a, flag);
  if (v !== undefined && !values.includes(v)) throw usage(`${flag} ${values.join("|")}`);
  return v;
};

export async function requests(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = need(a, 1, REQUESTS_USE);
  const c = client(e.ctx(), e.fetch);
  if (sub === "get") {
    const id = need(a, 2, "bivrotha requests get <requestId>");
    const body = (await c.mgmt("GET", "requests", { query: { requestId: id } })) as {
      requests?: unknown[];
    } | null;
    if (!body?.requests?.length)
      throw new CliError(`no request ${id} found for this org`, EXIT.NOT_FOUND);
    return body;
  }
  if (sub !== "list" && sub !== "ls") throw usage(REQUESTS_USE);
  const since = str(a, "--since");
  const body = (await c.mgmt("GET", "requests", {
    query: {
      status: oneOf(a, "--status", ["error", "ok"]),
      source: oneOf(a, "--source", ["api", "edge"]),
      since: since && instant(since, 0),
      limit: str(a, "--limit"),
    },
  })) as { requests?: unknown[] } | null;
  return shown(e, body, body?.requests ?? []);
}

interface AuditEntry {
  seq: number;
  at: string;
  actor: string;
  action: string;
  target: string | null;
  detail?: unknown;
  hash?: string;
}
interface AuditPage {
  entries: AuditEntry[];
  nextAfterSeq: number | null;
}

const auditPage = async (c: Client, query: Record<string, string | number | undefined>) =>
  ((await c.mgmt("GET", "audit", { query })) as AuditPage | null) ?? {
    entries: [],
    nextAfterSeq: null,
  };

/** A time flag: ISO instant or relative (30m, 24h, 7d). */
const when = (a: Env["args"], flag: string): string | undefined => {
  const v = str(a, flag);
  return v === undefined ? undefined : instant(v, 0);
};

const auditFilters = (a: Env["args"]) => ({
  log: oneOf(a, "--log", ["admin", "data"]),
  actor: str(a, "--actor"),
  actorType: oneOf(a, "--actor-type", [
    "user",
    "service_account",
    "agent",
    "key",
    "visitor",
    "operator",
    "system",
  ]),
  tokenId: str(a, "--token-id"),
  requestId: str(a, "--request-id"),
  subject: str(a, "--subject"),
  action: str(a, "--action"),
  target: str(a, "--target"),
});

const auditLine = (r: AuditEntry) =>
  `${r.at}  ${r.actor.padEnd(36)} ${r.action.padEnd(28)} ${r.target ?? ""}\n`;

async function auditList(e: Env, c: Client): Promise<unknown> {
  const a = e.args;
  const base = {
    ...auditFilters(a),
    since: when(a, "--since"),
    until: when(a, "--until"),
    limit: str(a, "--limit"),
  };
  if (!has(a, "--all")) {
    const page = await auditPage(c, { ...base, afterSeq: str(a, "--cursor") });
    if (page.nextAfterSeq !== null)
      e.io.err(`more rows: --cursor ${page.nextAfterSeq} (or --all)\n`);
    return shown(e, page, page.entries);
  }
  const entries: AuditEntry[] = [];
  let after = str(a, "--cursor");
  for (;;) {
    const page = await auditPage(c, { ...base, afterSeq: after });
    entries.push(...page.entries);
    if (page.nextAfterSeq === null) break;
    after = String(page.nextAfterSeq);
  }
  return shown(e, { entries, nextAfterSeq: null }, entries);
}

/**
 * `audit tail`: polls the audit log (the server has no stream) and prints rows past the last seq it
 * saw; the first poll only asks for rows from the moment of the call. A 5xx or a network error is
 * reported and retried; anything else ends the command. `o` is for tests.
 */
export async function auditTail(
  e: Env,
  o: { sleep?: (ms: number) => Promise<void>; stop?: () => boolean } = {},
): Promise<number> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const mode = outputMode(a);
  const wait = o.sleep ?? sleep;
  const every = (Number(str(a, "--interval")) || 2) * 1000;
  const since = new Date().toISOString();
  let after = 0;
  let first = true;
  e.io.err(`tailing the audit log of ${c.ctx.org ?? "(no org)"}; Ctrl-C to stop\n`);
  while (!o.stop?.()) {
    try {
      for (;;) {
        const page = await auditPage(c, {
          ...auditFilters(a),
          ...(after ? { afterSeq: after } : { since }),
          limit: 500,
        });
        for (const r of page.entries) {
          if (mode === "table") e.io.out(auditLine(r));
          else e.io.out(streamLine({ ...r }, mode, first));
          first = false;
          after = r.seq;
        }
        if (page.nextAfterSeq === null) break;
      }
    } catch (err) {
      if (!(err instanceof CliError) || err.code !== EXIT.UNAVAILABLE) throw err;
      e.io.err(`warning: ${err.message}; retrying\n`);
    }
    if (o.stop?.()) break;
    await wait(every);
  }
  return EXIT.OK;
}

const ndjson = (r: unknown): string[] =>
  (typeof r === "string" ? r : JSON.stringify(r)).split("\n").filter(Boolean);

/**
 * `audit export [--from t] [--to t] [--out file]`: GET /audit-export pages (10000 rows) from the
 * first row at or after --from, keeping rows before --to, then one chain_proof line for the kept
 * slice (count, anchor, head, first and last seq, whether the rows link). Each entry keeps its
 * `material`, so anyone can recompute its hash.
 */
async function auditExport(e: Env, c: Client): Promise<number> {
  const a = e.args;
  const from = when(a, "--from");
  const to = when(a, "--to");
  let after = 0;
  if (from) {
    const head = await auditPage(c, { since: from, limit: 1 });
    const seq = head.entries[0]?.seq;
    after = seq === undefined ? Number.POSITIVE_INFINITY : seq - 1;
  }
  const rows: Record<string, unknown>[] = [];
  let more = Number.isFinite(after);
  while (more) {
    const text = await c.mgmt("GET", "audit-export", { query: { afterSeq: after, limit: 10000 } });
    const page = ndjson(text)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.type === "entry");
    for (const r of page) {
      if (to && String(r.at) >= to) {
        more = false;
        break;
      }
      rows.push(r);
    }
    const last = page.at(-1);
    if (!last || page.length < 10000) more = false;
    else after = Number(last.seq);
  }
  const first = rows[0];
  const last = rows.at(-1);
  const bad = rows.find((r, i) => i > 0 && r.prevHash !== rows[i - 1]?.hash);
  const proof = {
    type: "chain_proof",
    count: rows.length,
    anchor: first?.prevHash ?? "",
    head: last?.hash ?? null,
    firstSeq: first?.seq ?? null,
    lastSeq: last?.seq ?? null,
    linked: !bad,
    brokenAtSeq: bad?.seq ?? null,
  };
  const text = `${[...rows, proof].map((r) => JSON.stringify(r)).join("\n")}\n`;
  const out = str(a, "--out");
  if (out) {
    writeFileSync(out, text);
    e.io.err(`wrote ${rows.length} audit entries to ${out}\n`);
  } else e.io.out(text);
  return EXIT.OK;
}

export async function audit(e: Env): Promise<unknown> {
  const sub = need(e.args, 1, AUDIT_USE);
  if (sub === "tail") return auditTail(e);
  const c = client(e.ctx(), e.fetch);
  if (sub === "list" || sub === "ls") return auditList(e, c);
  if (sub === "export") return auditExport(e, c);
  if (sub === "actions")
    return c.mgmt("GET", "audit/actions", {
      query: { log: oneOf(e.args, "--log", ["admin", "data"]) },
    });
  throw usage(AUDIT_USE);
}

export const command: Command[] = [
  {
    names: ["requests", "request"],
    run: requests,
    help: { requests: REQUESTS_HELP },
    complete: { requests: ["get", "list"] },
  },
  {
    names: ["audit"],
    run: audit,
    help: { audit: AUDIT_HELP },
    complete: { audit: ["list", "actions", "tail", "export"] },
  },
];
