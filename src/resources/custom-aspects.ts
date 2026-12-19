import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); next to `aspects`. */
export const order = 381;

// PF-47: the aspects an org defines for itself, named x.<name>.
export const resource: Resource = {
  name: "custom-aspects",
  aliases: ["customAspects", "custom-aspect"],
  path: "aspects/custom",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PUT",
  flagQuery: { "--search": "search", "--sensitivity": "sensitivity", "--depth": "depth" },
  note:
    "your org's own aspects, x.<name>: list [--search q]; get <x.name> [--depth 2]; " +
    'create --data \'{"key":"x.marketplaces_connected","label":"Marketplaces connected","type":"integer","halfLifeDays":30}\'; ' +
    "update <x.name> --data {…} replaces it (the type cannot change); delete <x.name>. " +
    "Also: `bivrotha aspects custom set <x.name> --label … --type …`",
};
