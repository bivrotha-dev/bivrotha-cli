import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 381;

export const resource: Resource = {
  name: "aspect-domains",
  aliases: ["aspect-domain"],
  path: "aspects/domains",
  verbs: ["list"],
  why: {
    get: "list shows every domain with its `disabled` switch",
    create:
      "domains are part of the standard map; switch one off with `aspect-domains off <domain>`",
    update: "use `aspect-domains off <domain>` and `aspect-domains on <domain>`",
    delete: "use `aspect-domains on <domain>` to read the domain from events again",
  },
  key: "path",
  actions: { off: ["PUT", "override"], on: ["DELETE", "override"] },
  actionBody: ["off"],
  note:
    "list; off <domain> switches the whole domain off for this org (no aspect of it is read from events); " +
    "on <domain> reads it again. Use it when a field you already send shares a domain's name; " +
    "declaring the field in your event schema shields that field alone (see aspect-collisions)",
};
