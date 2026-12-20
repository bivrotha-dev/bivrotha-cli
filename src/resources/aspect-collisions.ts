import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 382;

export const resource: Resource = {
  name: "aspect-collisions",
  aliases: ["aspect-collision"],
  path: "aspects/collisions",
  verbs: ["list"],
  why: {
    get: "list shows every clash",
    create: "a collision is found, not made: it is a field you send that shares an aspect's name",
    update:
      "declare the field in your event schema, or switch the domain off with `aspect-domains off <domain>`",
    delete:
      "declare the field in your event schema, or switch the domain off with `aspect-domains off <domain>`",
  },
  key: "path",
  note:
    "list shows the fields you send that share a name with an aspect key or domain, the aspects their " +
    "children map to, and whether your own event schema declares them (shielded: never read as an aspect)",
};
