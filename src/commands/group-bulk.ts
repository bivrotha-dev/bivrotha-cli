import { readFileSync, writeFileSync } from "node:fs";
import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";
import { records } from "./imports.ts";

const enc = encodeURIComponent;

export const GROUP_BULK_HELP = `bivrotha group import <file.ndjson|file.csv> [--source s] [--observed-at t] [--failed rejected.ndjson]
bivrotha group rekey <from> <to> [--merge]
bivrotha group history <groupId> [--key k] [--limit n] [--cursor c]
  import writes the groups of a file, 1,000 to a call, and prints the counts. A line of an NDJSON file is a group
  ({"groupId":"store:1","traits":{...},"members":[...]}); a CSV has a header with groupId, and optionally kind,
  parent, source and observedAt, and every other column is a trait (an empty cell leaves the trait alone, the
  word null removes it). A trait whose stored time is newer than --observed-at is not written. Rows that
  failed go to --failed as NDJSON, to be fixed and sent again. rekey renames a group id (--merge into an
  existing group). history lists what was written to the group's traits, newest first. Server credential.`;

const CHUNK = 1000;

/** A CSV record's fields; a quoted field may hold commas, doubled quotes and line breaks. */
function fields(rec: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < rec.length; i++) {
    const ch = rec[i];
    if (q) {
      if (ch === '"' && rec[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

const cell = (v: string): unknown => {
  if (v === "null") return null;
  try {
    const j = JSON.parse(v);
    return typeof j === "object" && j !== null ? v : j;
  } catch {
    return v;
  }
};

/** The groups of an NDJSON or CSV file; a CSV column that is not a group field is a trait. */
export function parseGroups(text: string, name: string): Record<string, unknown>[] {
  const recs = records(text);
  if (!name.toLowerCase().endsWith(".csv")) return recs.map((r) => JSON.parse(r));
  const head = fields(recs.shift() ?? "");
  const own = new Set(["groupId", "kind", "parent", "source", "observedAt"]);
  if (!head.includes("groupId")) throw usage("a CSV needs a groupId column");
  return recs.map((r) => {
    const g: Record<string, unknown> = {};
    const traits: Record<string, unknown> = {};
    fields(r).forEach((v, i) => {
      const k = head[i] as string;
      if (v === "") return;
      if (own.has(k)) g[k] = k === "parent" && v === "null" ? null : v;
      else traits[k] = cell(v);
    });
    if (Object.keys(traits).length) g.traits = traits;
    return g;
  });
}

/** `group import|rekey|history` (EV-94). */
export async function groupBulk(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = a.pos[1];
  const c = client(e.ctx(), e.fetch);
  if (sub === "rekey") {
    const from = need(a, 2, GROUP_BULK_HELP);
    const to = need(a, 3, GROUP_BULK_HELP);
    return c.edge("POST", "v1/groups/rekey", {
      body: { from, to, ...(has(a, "--merge") ? { merge: true } : {}) },
    });
  }
  if (sub === "history") {
    const id = need(a, 2, GROUP_BULK_HELP);
    const query = {
      ...(str(a, "--key") ? { key: str(a, "--key") } : {}),
      ...(str(a, "--limit") ? { limit: str(a, "--limit") } : {}),
      ...(str(a, "--cursor") ? { cursor: str(a, "--cursor") } : {}),
    };
    return c.edge("GET", `v1/groups/${enc(id)}/traits/history`, { query });
  }
  const file = need(a, 2, GROUP_BULK_HELP);
  const defaults = {
    ...(str(a, "--source") ? { source: str(a, "--source") } : {}),
    ...(str(a, "--observed-at") ? { observedAt: str(a, "--observed-at") } : {}),
  };
  const groups = parseGroups(readFileSync(file, "utf8"), file).map((g) => ({ ...defaults, ...g }));
  const total = { read: groups.length, ok: 0, error: 0 };
  const failed: unknown[] = [];
  for (let i = 0; i < groups.length; i += CHUNK) {
    const chunk = groups.slice(i, i + CHUNK);
    const out = (await c.edge("POST", "v1/groups/batch", { body: { groups: chunk } })) as {
      results: { index: number; status: string; error?: unknown }[];
    };
    for (const r of out.results) {
      if (r.status === "ok") total.ok++;
      else {
        total.error++;
        failed.push({ ...chunk[r.index], error: r.error });
      }
    }
  }
  const path = str(a, "--failed");
  if (failed.length && path)
    writeFileSync(path, `${failed.map((f) => JSON.stringify(f)).join("\n")}\n`);
  return { ...total, ...(failed.length && path ? { failed: path } : {}) };
}

export const command: Command = {
  names: ["group", "groups"],
  when: (a) => ["import", "rekey", "history"].includes(a.pos[1] ?? ""),
  run: groupBulk,
  summary: "group import|rekey|history: bulk group sync, rename a group id, trait history",
  help: { group: GROUP_BULK_HELP },
  complete: { group: ["import", "rekey", "history"] },
};
