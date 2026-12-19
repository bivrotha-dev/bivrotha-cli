import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 330;

export const resource: Resource = {
  name: "consent-purposes",
  aliases: ["purposes"],
  path: "consent/purposes",
  verbs: ["list", "get"],
  key: "path",
  singleton: true,
  why: {
    create: "the purpose vocabulary is fixed by the platform (one list for API, engine and edge)",
    update: "the purpose vocabulary is fixed by the platform",
    delete: "the purpose vocabulary is fixed by the platform",
  },
  note: "the purpose vocabulary, aliases and sensitive categories",
};
