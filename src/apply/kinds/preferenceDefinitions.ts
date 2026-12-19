import { type Adapter, byName, enc, prefPut, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 270;

// PREF-3: custom preference keys (the standard keys are built in and not managed here).
export const kind = {
  key: byName,
  compare: ["type", "allowed", "description"],
  async list(ctx) {
    const j = (await ctx.call("GET", "preferences/definitions")) as { custom?: unknown[] } | null;
    return rowsOf(j?.custom ?? []).map((r) => ({
      name: String(r.key),
      type: r.type,
      allowed: r.allowed ?? [],
      description: r.description ?? "",
    }));
  },
  create: (ctx, d) => prefPut(ctx, d),
  update: (ctx, d) => prefPut(ctx, d),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `preferences/definitions?key=${enc(l.name)}`)),
} satisfies Adapter;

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
    },
  },
};
