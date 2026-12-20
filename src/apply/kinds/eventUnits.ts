import { type Adapter, enc, type Item } from "./_lib.ts";

/** Position in the apply order: before the schemas whose `units` fields name them. */
export const order = 358;

// EV-54: the org's units that are not ISO 4217 currencies. `name` is the unit's code. Removing one
// keeps the values already stored; changing the decimals of a unit that events carry is refused
// (409 unit_in_use), which apply reports as the error.
const body = (d: Item) => ({
  code: d.name,
  decimals: d.decimals,
  kind: d.kind ?? "other",
  label: d.label ?? "",
});

export const kind = {
  key: (i: Item) => String(i.name).toUpperCase(),
  compare: ["decimals", "kind", "label"],
  async list(ctx) {
    const j = (await ctx.call("GET", "events/units")) as { items?: Item[] } | null;
    return (j?.items ?? []).map((r) => ({
      name: String(r.code),
      decimals: r.decimals,
      kind: r.kind,
      label: r.label ?? "",
    }));
  },
  create: async (ctx, d) => void (await ctx.call("PUT", "events/units", body(d))),
  update: async (ctx, d) => void (await ctx.call("PUT", "events/units", body(d))),
  remove: async (ctx, l) => void (await ctx.call("DELETE", `events/units/${enc(String(l.name))}`)),
} satisfies Adapter;

/** JSON Schema of the `eventUnits` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Units that are not ISO 4217 currencies (EV-54): points, credits, tokens, stablecoins. A schema field of type units, {amount, unit}, is rounded to the unit's decimals and reported on its own line, never converted.",
  items: {
    type: "object",
    required: ["name", "decimals"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^[A-Za-z][A-Za-z0-9_]{1,11}$",
        description: "The unit's code, e.g. USDC. An ISO 4217 currency code is refused.",
      },
      decimals: { type: "integer", minimum: 0, maximum: 18 },
      kind: { enum: ["crypto", "points", "credits", "other"] },
      label: { type: "string", maxLength: 80 },
    },
  },
};
