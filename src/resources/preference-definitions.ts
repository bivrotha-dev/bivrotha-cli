import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 160;

export const resource: Resource = {
  name: "preference-definitions",
  aliases: ["preferences", "prefs"],
  path: "preferences/definitions",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "key",
  create: "PUT",
  update: "PUT-collection",
  switchQuery: { "--purge": "purge" },
  note:
    "update <key> --data '{\"type\":...}' upserts (a standard key takes label, labels, displayGroup, order, maxItems, infer, minScore only: update category --data '{\"infer\":\"off\"}'); list shows standard and custom keys; delete and a change that leaves stored values no longer fitting answer 409 unless --purge (sends purge=1)",
};
