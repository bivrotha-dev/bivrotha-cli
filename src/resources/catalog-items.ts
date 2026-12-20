import { readFileSync } from "node:fs";
import { has, str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

const USE =
  'bivrotha catalog-items patch [--catalog <name>] --data \'{"id":..,"price":..}\' | --file patches.json|ndjson';

/** The patches of --data/--file: one item object, {items: [...]}, a JSON array, or one object per ndjson line. */
async function patches(
  a: Parameters<NonNullable<Resource["custom"]>[string]>[1],
): Promise<unknown[]> {
  const f = str(a, "--file");
  if (f && /\.(ndjson|jsonl)$/.test(f))
    return readFileSync(f, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l));
  if (f && /\.json$/.test(f)) {
    const j: unknown = JSON.parse(readFileSync(f, "utf8"));
    if (Array.isArray(j)) return j;
  }
  const { readBody } = await import("../resources.ts");
  const b = readBody(a);
  if (Array.isArray(b.items)) return b.items;
  if (!b.id) throw usage(USE);
  return [b];
}

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 200;

export const resource: Resource = {
  name: "catalog-items",
  aliases: ["items"],
  path: "catalogs/items",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "id",
  getQuery: true,
  create: "PUT",
  update: "PUT-collection",
  flagQuery: {
    "--catalog": "catalog",
    "--cursor": "cursor",
    "--limit": "limit",
    "--fields": "fields",
    "--kind": "kind",
  },
  bulk: "items",
  custom: {
    // list: RC-35 filters (--owner, --category, --brand, --available true|false, --taxonomy-source auto|manual|mapped|none,
    // --updated-since, --search, --sort, --count only); they go as filter[...] and make the answer a filtered listing
    list: async (c, a) => {
      const { listAll, listQuery } = await import("../resources.ts");
      const q: Record<string, string> = {};
      for (const [flag, p] of Object.entries({
        "--catalog": "catalog",
        "--fields": "fields",
        "--updated-since": "updatedSince",
        "--count": "count",
        "--owner": "filter[owner]",
        "--category": "filter[category]",
        "--brand": "filter[brand]",
        "--available": "filter[available]",
        "--taxonomy-source": "filter[taxonomySource]",
      })) {
        const v = str(a, flag);
        if (v !== undefined) q[p] = v;
      }
      const query = { ...listQuery(a), ...q };
      return has(a, "--all")
        ? listAll(c, "catalogs/items", query, a)
        : c.mgmt("GET", "catalogs/items", { query, list: true });
    },
    // delete <id>, or delete --filter owner=seller-12,available=false [--dry-run] (RC-37): the filter keys are
    // owner, category, brand, available, taxonomySource, updatedBefore; --dry-run counts and deletes nothing
    delete: async (c, a) => {
      const catalog = str(a, "--catalog") ?? "default";
      const f = str(a, "--filter");
      if (!f) {
        const ids = a.pos.slice(2);
        if (ids.length === 0)
          throw usage(
            "bivrotha catalog-items delete <id> [<id>...] [--purge-signals] | --filter owner=seller-12 [--dry-run]",
          );
        const purge = has(a, "--purge-signals");
        let deleted = 0;
        const purged = { pairs: 0, popularity: 0, interactions: 0 };
        for (let i = 0; i < ids.length; i += 1000) {
          const r = (await c.mgmt("DELETE", "catalogs/items", {
            body: {
              catalog,
              ids: ids.slice(i, i + 1000),
              ...(purge ? { purgeSignals: true } : {}),
            },
          })) as { deleted?: number; purged?: typeof purged } | null;
          deleted += r?.deleted ?? 0;
          purged.pairs += r?.purged?.pairs ?? 0;
          purged.popularity += r?.purged?.popularity ?? 0;
          purged.interactions += r?.purged?.interactions ?? 0;
        }
        return { catalog, deleted, ...(purge ? { purged } : {}) };
      }
      const filter: Record<string, unknown> = {};
      for (const kv of f.split(",")) {
        const i = kv.indexOf("=");
        if (i < 1) throw usage("--filter takes key=value pairs, comma separated: owner=seller-12");
        const k = kv.slice(0, i).trim();
        const v = kv.slice(i + 1);
        filter[k] = k === "available" ? v === "true" : v;
      }
      return c.mgmt("DELETE", "catalogs/items", {
        body: { catalog, filter, ...(has(a, "--dry-run") ? { dryRun: true } : {}) },
      });
    },
    // preview --file items.json|ndjson (or --data): what up to 100 items would be mapped to and why; stores nothing (RC-41)
    preview: async (c, a) => {
      const items = await patches(a);
      if (items.length === 0 || items.length > 100)
        throw usage("bivrotha catalog-items preview --file items.json|ndjson (1-100 items)");
      return c.mgmt("POST", "catalogs/items/preview", { body: { items } });
    },
    // actions --catalog <name>: the actions of a catalog of kind actions with the lift the daily job measured (MK-20)
    actions: (c, a) =>
      c.mgmt("GET", "catalogs/actions", { query: { catalog: str(a, "--catalog") ?? "default" } }),
    // PATCH merges (null clears, never creates); the generic router only knows PUT, 1000 items a call
    patch: async (c, a) => {
      const items = await patches(a);
      if (items.length === 0) throw usage(USE);
      const catalog = str(a, "--catalog") ?? "default";
      let updated = 0;
      const notFound: string[] = [];
      const skipped: unknown[] = [];
      for (let i = 0; i < items.length; i += 1000) {
        const r = (await c.mgmt("PATCH", "catalogs/items", {
          body: { catalog, items: items.slice(i, i + 1000) },
        })) as { updated?: number; notFound?: string[]; skipped?: unknown[] } | null;
        updated += r?.updated ?? 0;
        notFound.push(...(r?.notFound ?? []));
        skipped.push(...(r?.skipped ?? []));
      }
      return { catalog, updated, notFound, ...(skipped.length ? { skipped } : {}) };
    },
  },
  note:
    "--catalog <name> (default `default`); create/update upsert one item " +
    '(--data \'{"id":..,"title":..}\'); list pages with --cursor; ' +
    "--fields vector also returns each item's vector; create/update --file items.ndjson upserts a file of items (one JSON object per line, 1000 a call); " +
    "replace --file items.json swaps the whole catalog (replace session: nothing is deleted until commit); replace --owner seller-9 swaps only that owner's items, --force accepts a replace that would delete more than the catalog's replaceMaxDeleteShare, --takeover aborts another open session; " +
    "list filters: --owner --category --brand --available true|false --taxonomy-source auto|manual|mapped|none --updated-since <iso> --search <text> --sort id|updatedAt|createdAt (- descends) --count only; " +
    "delete --filter owner=seller-12 [--dry-run] deletes every match and --dry-run only counts them; delete <id> [<id>...] --purge-signals (1000 ids a call) and replace --purge-signals also delete the id's co-visit, popularity and interaction rows (for an id you will reuse; on replace, those of every id the commit deletes); " +
    "status (active, reserved, sold, ended) and soldAt: a sold or ended item stays readable and works as a similar anchor until the catalog's soldRetentionDays pass, but is never recommended; a create/update without status puts it back to active, patch changes only the status; " +
    "create/update replace each item (omitted fields are cleared), patch changes only the fields you send (null clears, unknown ids come back in notFound); " +
    "preview --file items.json shows what up to 100 items would be mapped to, the nodes with their rule or words, and stores nothing; " +
    "--kind actions on the first create/update makes the catalog one of actions (items may then carry eligibleWhen, doneWhen and goal; the kind never changes after); " +
    "actions --catalog <name> lists a catalog's actions with the measured lift of each; " +
    "bulk loads from a file url: `bivrotha catalog-imports`",
};
