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
  note: "update <key> --data '{\"type\":...}' upserts; list shows standard and custom keys",
};
