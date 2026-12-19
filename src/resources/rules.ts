import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 290;

export const resource: Resource = {
  name: "rules",
  aliases: ["identity-rules", "identity"],
  path: "identity/rules",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "id",
  getById: true,
  update: "PUT-collection",
  singleton: true,
  note:
    "get <version> reads one version; create/update save a new version; " +
    "delete saves the default rules as a new version (history is kept)",
};
