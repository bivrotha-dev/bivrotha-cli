import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 300;

export const resource: Resource = {
  name: "invitations",
  aliases: ["invitation", "invites", "invite"],
  path: "invitations",
  verbs: ["list", "get", "create", "delete"],
  key: "path",
  orgBody: true,
  why: { update: "an invitation is fixed once sent: delete it and invite again" },
  note: 'create --data \'{"email":..,"role":"viewer"}\' invites; delete <id> withdraws it',
};
