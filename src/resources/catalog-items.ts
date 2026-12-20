import { readFileSync } from "node:fs";
import { str, usage } from "../args.ts";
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
  },
  bulk: "items",
  custom: {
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
    "replace --file items.json swaps the whole catalog (replace session: nothing is deleted until commit); " +
    "status (active, reserved, sold, ended) and soldAt: a sold or ended item stays readable and works as a similar anchor until the catalog's soldRetentionDays pass, but is never recommended; a create/update without status puts it back to active, patch changes only the status; " +
    "create/update replace each item (omitted fields are cleared), patch changes only the fields you send (null clears, unknown ids come back in notFound); " +
    "bulk loads from a file url: `bivrotha catalog-imports`",
};
