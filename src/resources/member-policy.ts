import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 350;

export const resource: Resource = {
  name: "member-policy",
  aliases: ["member-policies"],
  path: "consent/member-policy",
  verbs: ["list", "get", "create", "update"],
  key: "path",
  update: "PUT-collection",
  singleton: true,
  why: {
    delete:
      "every org has exactly one member policy, and an empty one drops every event: " +
      "update allowedPurposes instead",
  },
  note:
    "list shows the purposes the org may process at all; " +
    'update --data \'{"allowedPurposes":["analytics"]}\' replaces them',
};
