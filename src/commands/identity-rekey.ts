import { readFileSync } from "node:fs";
import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { type Client, client } from "../http.ts";

/** Pairs per request of POST /identity/rekey. */
export const REKEY_CHUNK = 1000;

const USE = `bivrotha identity rekey <from> <to> [--merge] [--dry-run]
bivrotha identity rekey --file <pairs.csv|pairs.ndjson> [--merge] [--dry-run]
  Changes an account id (or merges two accounts): the profile keeps its history, preferences, groups
  and consent state under <to>, and <from> stays a retired id that still reaches it.
  An id is the account id or account:<id>. A <to> that belongs to another profile is refused
  (target_exists) unless --merge is given; unmerge reverses a merge.
  --file takes a CSV with a header naming from and to (or NDJSON lines {"from","to"}); the pairs go
  1000 to a request, and the answer is the counts plus the pairs that were refused.
  --dry-run reports what would move and changes nothing.`;

export interface RekeyPair {
  from: string;
  to: string;
}

const subject = (id: string) => (id.startsWith("account:") ? id : `account:${id}`);
const bad = (line: number, why: string) => new CliError(`line ${line}: ${why}`, EXIT.USAGE);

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

function pairOf(from: string, to: string, line: number): RekeyPair {
  for (const id of [from, to]) {
    const bare = id.replace(/^account:/, "");
    if (!bare || bare.length > 256) throw bad(line, "an account id is 1 to 256 characters");
  }
  if (subject(from) === subject(to)) throw bad(line, "from and to are the same account id");
  return { from: subject(from), to: subject(to) };
}

/**
 * Pairs from a file: NDJSON (one {from, to} per line) or, for a name ending in .csv, CSV with a
 * header naming from and to. Blank lines are skipped; a bad line stops the run before anything is sent.
 */
export function parseRekeyPairs(text: string, name: string): RekeyPair[] {
  const pairs: RekeyPair[] = [];
  const csv = /\.csv$/i.test(name);
  let cols: [number, number] | undefined;
  text.split(/\r?\n/).forEach((raw, i) => {
    const n = i + 1;
    if (!raw.trim()) return;
    if (csv) {
      const c = cells(raw);
      if (!cols) {
        const at = (k: string) => c.findIndex((h) => h.toLowerCase() === k);
        cols = [at("from"), at("to")];
        if (cols[0] < 0 || cols[1] < 0) throw bad(n, "the CSV header must name from and to");
        return;
      }
      pairs.push(pairOf(c[cols[0]] ?? "", c[cols[1]] ?? "", n));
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
    pairs.push(pairOf(String(o.from ?? ""), String(o.to ?? ""), n));
  });
  if (!pairs.length) throw new CliError("no pairs in the file", EXIT.USAGE);
  return pairs;
}

export interface RekeyRun {
  dryRun: boolean;
  pairs: number;
  /** Pairs by status: rekeyed, merged, not_found, target_exists, frozen, invalid, failed. */
  counts: Record<string, number>;
  /** The pairs that were not changed, with the reason. */
  problems: {
    pair: number;
    from: string;
    to: string;
    status: string;
    code?: string;
    message?: string;
  }[];
}

/** Sends the pairs in chunks of 1000 and joins the answers; `pair` counts over the whole file. */
export async function rekeyFile(
  c: Client,
  file: string,
  o: { merge: boolean; dryRun: boolean },
  read: (f: string) => string = (f) => readFileSync(f, "utf8"),
): Promise<RekeyRun> {
  const pairs = parseRekeyPairs(read(file), file);
  const out: RekeyRun = { dryRun: o.dryRun, pairs: pairs.length, counts: {}, problems: [] };
  for (let i = 0; i < pairs.length; i += REKEY_CHUNK) {
    const chunk = pairs.slice(i, i + REKEY_CHUNK);
    const r = (await c.mgmt("POST", "identity/rekey", {
      body: {
        pairs: chunk,
        ...(o.merge ? { merge: true } : {}),
        ...(o.dryRun ? { dryRun: true } : {}),
      },
    })) as { results?: { status: string; error?: { code?: string; message?: string } }[] };
    (r.results ?? []).forEach((row, k) => {
      out.counts[row.status] = (out.counts[row.status] ?? 0) + 1;
      if (row.status === "rekeyed" || row.status === "merged") return;
      const p = chunk[k];
      out.problems.push({
        pair: i + k + 1,
        from: p?.from ?? "",
        to: p?.to ?? "",
        status: row.status,
        ...(row.error?.code ? { code: row.error.code } : {}),
        ...(row.error?.message ? { message: row.error.message } : {}),
      });
    });
  }
  return out;
}

/** `identity rekey` on the management API (POST /identity/rekey); the other `identity ...` commands are not touched. */
export const command: Command = {
  names: ["identity"],
  when: (a) => a.pos[1] === "rekey",
  complete: { identity: ["rekey"] },
  help: { "identity rekey": USE },
  summary: "identity rekey: change an account id or merge two accounts (--file for many)",
  async run(e) {
    const a = e.args;
    const c = client(e.ctx(), e.fetch);
    const o = { merge: has(a, "--merge"), dryRun: has(a, "--dry-run") };
    const file = str(a, "--file");
    if (file) return rekeyFile(c, file, o);
    const [from, to] = [a.pos[2], a.pos[3]];
    if (!from || !to) throw usage(USE);
    const p = pairOf(from, to, 1);
    return c.mgmt("POST", "identity/rekey", {
      body: { ...p, ...(o.merge ? { merge: true } : {}), ...(o.dryRun ? { dryRun: true } : {}) },
    });
  },
};
