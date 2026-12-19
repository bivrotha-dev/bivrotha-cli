import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 380;

export const resource: Resource = {
  name: "aspects",
  aliases: ["aspect"],
  path: "aspects",
  verbs: ["list", "get"],
  why: {
    create:
      "aspects are the standard map; define your own x.<name> aspects with `custom-aspects create`",
    update: "override a standard aspect with `aspects override <key> --data …`",
    delete: "disable a standard aspect with `aspects override <key> --data '{\"disabled\":true}'`",
  },
  key: "path",
  getById: true,
  flagQuery: {
    "--search": "search",
    "--domain": "domain",
    "--sensitivity": "sensitivity",
    "--depth": "depth",
  },
  actions: { override: ["PUT", "override"], "clear-override": ["DELETE", "override"] },
  actionBody: ["override"],
  note:
    "list [--search age] [--domain demographics,parenting]; get <domain.name> [--depth 2] shows relations; " +
    'override <key> --data \'{"disabled":true}\' or \'{"label":…,"purposes":[…],"explicitConsent":true}\'; ' +
    "clear-override <key>",
};
