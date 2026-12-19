import type { Resource } from "./_types.ts";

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
  flagQuery: { "--catalog": "catalog", "--cursor": "cursor", "--limit": "limit", "--fields": "fields" },
  bulk: "items",
  note:
    "--catalog <name> (default `default`); create/update upsert one item " +
    '(--data \'{"id":..,"title":..}\'); list pages with --cursor; ' +
    "--fields vector also returns each item's vector; create/update --file items.ndjson upserts a file of items (one JSON object per line, 1000 a call); " +
    "replace --file items.json swaps the whole catalog (replace session: nothing is deleted until commit)",
};
