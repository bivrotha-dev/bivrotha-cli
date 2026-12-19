import { type Adapter, byName, type Ctx, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 270;

// PREF-3: custom preference keys (the standard keys are built in and not managed here).
export const kind = {
  key: byName,
  compare: ["type", "allowed", "description", "match"],
  async list(ctx) {
    const j = (await ctx.call("GET", "preferences/definitions")) as { custom?: unknown[] } | null;
    return rowsOf(j?.custom ?? []).map((r) => ({
      name: String(r.key),
      type: r.type,
      allowed: r.allowed ?? [],
      description: r.description ?? "",
      match: r.match ?? null,
    }));
  },
  create: (ctx, d) => put(ctx, d),
  update: (ctx, d) => put(ctx, d),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `preferences/definitions?key=${enc(l.name)}`)),
} satisfies Adapter;

// A definition without `match` clears it (the API replaces the definition), so the file is the truth.
async function put(ctx: Ctx, d: Item) {
  await ctx.call("PUT", "preferences/definitions", {
    key: d.name,
    type: d.type,
    allowed: d.allowed ?? [],
    description: d.description ?? "",
    match: d.match ?? null,
  });
}

/** JSON Schema of the `preferenceDefinitions` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description: "Custom preference keys (PREF-3). Standard keys are built in.",
  items: {
    type: "object",
    required: ["name", "type"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]{0,63}$",
      },
      type: {
        enum: ["string", "number", "boolean", "string_list", "enum", "enum_list", "price_band"],
      },
      allowed: {
        type: "array",
        items: {
          type: "string",
          minLength: 1,
          maxLength: 256,
        },
        maxItems: 200,
      },
      description: {
        type: "string",
        maxLength: 500,
      },
      match: {
        type: ["object", "null"],
        description:
          "Binds the key to an item field so recommend can rank by it: items whose field equals a stated value are lifted (x 1 + weight, default 0.5) or, with mode filter, kept only when they match.",
        required: ["field", "mode"],
        additionalProperties: false,
        properties: {
          field: {
            type: "string",
            pattern: "^(id|brand|category|owner|locale|currency|attributes\\.[^\\s.]+)$",
          },
          mode: { enum: ["lift", "filter"] },
          weight: { type: "number", minimum: 0, maximum: 5 },
        },
      },
    },
  },
};
