import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 70;

export const resource: Resource = {
  name: "audiences",
  aliases: ["audience"],
  path: "audiences",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PUT",
  note:
    "a preference rule's key is a standard key (size, brand, category, price_band, price_bands, condition, locale, channel_*, not_interested, hidden_brands, topics, paused_until) or a declared custom key (bivrotha preference-definitions list), optionally followed by a path into the value (price_band.max); an unknown key is a 422",
};
