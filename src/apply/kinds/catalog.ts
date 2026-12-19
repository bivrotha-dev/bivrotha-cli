import { type Adapter, byName, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 120;

// Section 8: catalog definitions (item fields, feeds) as config.
/** The sell-through score setting in the form both sides compare: the horizon has its default (MK-38). */
const sellScore = (s: unknown) => {
  const v = (s ?? {}) as { enabled?: unknown; horizonDays?: unknown };
  return { enabled: Boolean(v.enabled), horizonDays: Number(v.horizonDays ?? 30) };
};
const body = (d: Item) => ({
  name: d.name,
  description: d.description ?? "",
  ...(d.sellScore === undefined ? {} : { sellScore: sellScore(d.sellScore) }),
});

export const kind = {
  key: byName,
  compare: ["description", "sellScore"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "catalogs")).map((r) => ({
      ...r,
      name: String(r.name),
      // the live setting also carries status, auc and examples, which are not configuration
      ...(r.sellScore === undefined ? {} : { sellScore: sellScore(r.sellScore) }),
    }));
  },
  view: (d) => (d.sellScore === undefined ? d : { ...d, sellScore: sellScore(d.sellScore) }),
  // PUT upserts by name.
  create: async (ctx, d) => void (await ctx.call("PUT", "catalogs", body(d))),
  update: async (ctx, d) => void (await ctx.call("PUT", "catalogs", body(d))),
  remove: async (ctx, l) => void (await ctx.call("DELETE", `catalogs?name=${enc(l.name)}`)),
} satisfies Adapter;

/** JSON Schema of the `catalog` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Named recommendation catalogs (REC-4): PUT /catalogs upserts by name. Items and feeds are data, not config.",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
      },
      description: {
        type: "string",
        maxLength: 1000,
      },
      sellScore: {
        type: "object",
        description:
          "Sell-through score (MK-38): a per-catalog model of each item's chance to sell within horizonDays. Off by default; trained weekly once the catalog has 500 listed items with sales.",
        required: ["enabled"],
        additionalProperties: false,
        properties: {
          enabled: { type: "boolean" },
          horizonDays: { type: "integer", minimum: 7, maximum: 90, default: 30 },
        },
      },
    },
  },
};
