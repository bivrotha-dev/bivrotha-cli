import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 120;

export const resource: Resource = {
  name: "connectors",
  aliases: ["connector"],
  path: "connectors",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  update: "PATCH",
  note:
    "address one connection as <connector>/<sourceKey>; update changes purposes/mapping, " +
    "create it again to rotate secrets",
};
