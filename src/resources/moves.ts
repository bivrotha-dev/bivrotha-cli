import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 21;

export const resource: Resource = {
  name: "moves",
  aliases: ["move"],
  path: "properties/moves",
  verbs: ["list", "get", "delete"],
  key: "path",
  getById: true,
  // OP-21: the target org's owners decide (the context org is the target); delete withdraws (source)
  actions: { accept: ["POST", "accept"], reject: ["POST", "reject"] },
  why: {
    create: "ask with `properties move <id> --to <org>`",
    update: "a move is decided with accept or reject",
  },
  note:
    "property moves between orgs: list shows the ones the context org is part of; accept <moveId> " +
    "(in the target org) moves the property, reject <moveId> declines, delete <moveId> withdraws a waiting request",
};
