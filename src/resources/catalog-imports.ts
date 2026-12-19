import { str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 205;

const USE =
  "bivrotha catalog-imports create --url <https url> [--catalog <name>] [--format ndjson|json|csv|product_xml] [--mode upsert|replace] [--max-rejects n]";

export const resource: Resource = {
  name: "catalog-imports",
  aliases: ["catalog-import"],
  path: "catalogs/items/import",
  verbs: ["list", "get", "delete"],
  key: "id",
  getQuery: true,
  custom: {
    create: (c, a) => {
      const url = str(a, "--url");
      if (!url) throw usage(USE);
      const max = str(a, "--max-rejects");
      const n = max === undefined ? undefined : Number(max);
      if (n !== undefined && !Number.isInteger(n)) throw usage(USE);
      const body = {
        url,
        catalog: str(a, "--catalog") ?? "default",
        ...(str(a, "--format") ? { format: str(a, "--format") } : {}),
        ...(str(a, "--mode") ? { mode: str(a, "--mode") } : {}),
        ...(str(a, "--replace-id") ? { replaceId: str(a, "--replace-id") } : {}),
        ...(n === undefined ? {} : { maxRejects: n }),
      };
      return c.mgmt("POST", "catalogs/items/import", { body });
    },
    // the rejected lines (NDJSON), for `> rejects.ndjson`
    rejects: async (c, a) => {
      const id = a.pos[2];
      if (!id) throw usage("bivrotha catalog-imports rejects <id>");
      const r = await c.mgmt("GET", "catalogs/items/import/rejects", { query: { id } });
      // mgmt parses a one-line file as an object; print it as the one NDJSON line it was
      return r !== null && typeof r === "object" ? JSON.stringify(r) : r;
    },
  },
  why: { update: "an import cannot be changed; cancel it (delete <id>) and start another" },
  note:
    "load a catalog from a file at an https url as a background job (NDJSON, JSON, CSV, product XML; gzip is detected). " +
    "create --url ... answers the job id; get <id> shows its progress; list shows the recent imports; " +
    "delete <id> cancels it; rejects <id> prints the lines that could not become items",
};
