import { type Adapter, byName, enc, type Item } from "./_lib.ts";

/** Position in the apply order: with the other profile settings, before anything that reads a flag. */
export const order = 359;

// MK-102: the org's risk flag keys. A key is saved by name (PUT /profiles/flag-keys takes `key`);
// removing it makes the key inert again, and entries already on profiles stay.
const body = (d: Item) => ({
  key: d.name,
  inert: d.inert ?? true,
  description: d.description ?? "",
});

export const kind = {
  key: byName,
  compare: ["inert", "description"],
  async list(ctx) {
    const j = (await ctx.call("GET", "profiles/flag-keys")) as { keys?: Item[] } | null;
    return (j?.keys ?? []).map((r) => ({
      name: String(r.key),
      inert: r.inert,
      description: r.description ?? "",
    }));
  },
  create: async (ctx, d) => void (await ctx.call("PUT", "profiles/flag-keys", body(d))),
  update: async (ctx, d) => void (await ctx.call("PUT", "profiles/flag-keys", body(d))),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `profiles/flag-keys?key=${enc(String(l.name))}`)),
} satisfies Adapter;

/** JSON Schema of the `riskFlagKeys` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Risk flag keys (MK-102): whether a key's observed entries are hidden from audiences, journeys and predictions until a risk_flag_corroborated event confirms one. A key the file does not list is inert; removing one makes it inert again (entries already on profiles stay). At most 200 keys.",
  maxItems: 200,
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]{0,63}$",
        description: "The flag key: lower-case letters, digits and _, starting with a letter.",
      },
      inert: {
        type: "boolean",
        description:
          "true (default): observed entries stay on the profile but are not read until corroborated. false: the first signal counts.",
      },
      description: { type: "string", maxLength: 500 },
    },
  },
};
