import { readFileSync } from "node:fs";
import { need, str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

const BATCH = 1000;
const PUSH =
  "bivrotha predictions scores push <name> --file scores.ndjson|json   (rows: {subject, score, scoredAt?, value?})";

/** The rows of --file: a JSON array, {scores: [...]}, or one object per ndjson/jsonl line. */
function rowsOf(file: string): Record<string, unknown>[] {
  const text = readFileSync(file, "utf8");
  if (/\.(ndjson|jsonl)$/.test(file))
    return text
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  const j = JSON.parse(text) as Record<string, unknown>[] | { scores: Record<string, unknown>[] };
  return Array.isArray(j) ? j : j.scores;
}

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 100;

export const resource: Resource = {
  name: "predictions",
  aliases: ["prediction"],
  path: "predictions",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "name",
  getById: true,
  update: "PUT",
  custom: {
    // PF-96: scores you compute yourself, `scores push <name> --file` (1000 rows a call) or `scores remove <name> --subject`
    scores: async (c, a) => {
      const what = need(a, 2, PUSH);
      const name = encodeURIComponent(need(a, 3, PUSH));
      if (what === "remove") {
        const subject = str(a, "--subject");
        if (!subject) throw usage("bivrotha predictions scores remove <name> --subject <ref>");
        return c.mgmt("DELETE", `predictions/${name}/scores`, { query: { subject } });
      }
      if (what !== "push") throw usage(PUSH);
      const file = str(a, "--file");
      if (!file) throw usage(PUSH);
      const rows = rowsOf(file);
      let accepted = 0;
      const rejected: unknown[] = [];
      for (let i = 0; i < rows.length; i += BATCH) {
        const r = (await c.mgmt("PUT", `predictions/${name}/scores`, {
          body: { scores: rows.slice(i, i + BATCH) },
        })) as { accepted: number; rejected: { index: number }[] };
        accepted += r.accepted;
        for (const x of r.rejected) rejected.push({ ...x, index: x.index + i });
      }
      return { accepted, rejected };
    },
  },
  note:
    "an external model (PF-96) is defined with `update <name> --data '{\"source\":\"external\",\"purpose\":..,\"card\":{\"target\":..}}'`; " +
    "`scores push <name> --file scores.ndjson` uploads its scores (1000 rows a call) and prints the totals and the rejected rows; `scores remove <name> --subject <ref>` removes one",
};
