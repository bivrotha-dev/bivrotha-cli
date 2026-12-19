import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 310;

export const resource: Resource = {
  name: "users",
  aliases: ["user", "members"],
  path: "users",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  note:
    'update <userId> --data \'{"role":"admin"}\' changes the role; ' +
    "delete removes the member; create adds an existing user, invitations create invites by email",
};
