import { readFileSync } from "node:fs";
import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";

const USE = `bivrotha attribution codes set <code> <touchType> <touchId> [--expires <ISO time>|never] [--data '{"campaign":"x"}']
bivrotha attribution codes list [<touchType> [<touchId>]] [--limit 1..1000] [--cursor <nextCursor>]
bivrotha attribution codes get <code>
bivrotha attribution codes delete <code>
bivrotha attribution codes import <file.csv>
  Coupon and promotion codes that are touches (MK-59): an event that carries the code in coupon or coupons
  (any case) records the touch of its type and id, with no click. import reads a CSV whose first line names
  the columns code, touchType, touchId and optionally campaign, expiresAt; up to 1000 codes go in each request.
  Needs property.manage to change.`;

/** Codes per PUT: the API's limit. */
const CHUNK = 1000;

/** One CSV line into its fields: comma separated, a field may be "quoted" with "" for a quote. */
export function csvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

const COLUMNS: Record<string, string> = {
  code: "code",
  touchtype: "touchType",
  touch_type: "touchType",
  touchid: "touchId",
  touch_id: "touchId",
  campaign: "campaign",
  expiresat: "expiresAt",
  expires_at: "expiresAt",
};

/** The codes a CSV holds, from its header line; a row with a missing code, type or id is a usage error naming its line. */
export function parseCodesCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const head = csvLine(lines[0] ?? "").map((h) => COLUMNS[h.toLowerCase()]);
  for (const col of ["code", "touchType", "touchId"])
    if (!head.includes(col)) throw usage(`the CSV needs a header line naming ${col}\n${USE}`);
  return lines.slice(1).map((line, i) => {
    const cells = csvLine(line);
    const row: Record<string, string> = {};
    head.forEach((h, k) => {
      const v = cells[k];
      if (h && v) row[h] = v;
    });
    for (const f of ["code", "touchType", "touchId"])
      if (!row[f]) throw usage(`line ${i + 2} of the CSV has no ${f}`);
    return row;
  });
}

/** `attribution codes set|list|get|delete|import`. */
export const command: Command = {
  names: ["attribution"],
  when: (a) => a.pos[1] === "codes",
  summary: "`attribution codes set|list|get|delete|import`: coupon codes that are touches",
  help: { "attribution codes": USE },
  complete: { attribution: ["touch-types", "codes"] },
  async run(e) {
    const a = e.args;
    const op = a.pos[2];
    const c = client(e.ctx(), e.fetch);
    const path = "analytics/attribution/codes";
    if (op === "list")
      return c.mgmt("GET", path, {
        query: {
          touchType: a.pos[3],
          touchId: a.pos[4],
          limit: str(a, "--limit"),
          cursor: str(a, "--cursor"),
        },
      });
    if (op === "get") return c.mgmt("GET", path, { query: { code: need(a, 3, USE) } });
    if (op === "delete") return c.mgmt("DELETE", path, { query: { code: need(a, 3, USE) } });
    if (op === "import") {
      const rows = parseCodesCsv(readFileSync(need(a, 3, USE), "utf8"));
      if (rows.length === 0) throw usage("the CSV holds no codes");
      let written = 0;
      let requests = 0;
      for (let i = 0; i < rows.length; i += CHUNK) {
        await c.mgmt("PUT", path, { body: { codes: rows.slice(i, i + CHUNK) } });
        written += Math.min(CHUNK, rows.length - i);
        requests += 1;
      }
      return { written, requests };
    }
    if (op !== "set") throw usage(USE);
    const expires = str(a, "--expires");
    let extra: Record<string, unknown> = {};
    const data = str(a, "--data");
    if (data) {
      try {
        extra = JSON.parse(data) as Record<string, unknown>;
      } catch {
        throw usage("--data must be JSON");
      }
    }
    return c.mgmt("PUT", path, {
      body: {
        ...extra,
        code: need(a, 3, USE),
        touchType: need(a, 4, USE),
        touchId: need(a, 5, USE),
        ...(expires === undefined ? {} : { expiresAt: expires === "never" ? null : expires }),
      },
    });
  },
};
