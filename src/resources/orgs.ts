import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 10;

export const resource: Resource = {
  name: "orgs",
  aliases: ["org"],
  path: "orgs",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  actions: { restore: ["POST", "restore"] },
  note:
    "delete keeps an org with no live properties for 30 days and restore <id> brings it back " +
    "(409 org_not_empty while a property is not deleted, 409 restore_window_passed afterwards)",
};
