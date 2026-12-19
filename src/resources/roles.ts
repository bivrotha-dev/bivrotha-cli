import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 440;

export const resource: Resource = {
  name: "roles",
  aliases: ["role"],
  path: "roles",
  verbs: ["list", "get", "create", "delete"],
  key: "path",
  getById: true,
  orgBody: true,
  why: { update: "create with the same name replaces a custom role" },
  note:
    "list shows the permission matrix and every role (built-in, then custom); get <name> reads one. " +
    'create --data \'{"name":"analyst","permissions":["data.read"]}\' creates or replaces a custom role, ' +
    "assigned to members as custom:<name>; delete <name> fails while a member holds it",
};
