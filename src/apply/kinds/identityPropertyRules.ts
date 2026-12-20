import { type Adapter, byProperty, enc, type Item, propIds, saveRules } from "./_lib.ts";
import { schema as orgRules } from "./identityRules.ts";

/** Position in the apply order: right after the org's identity rules, which a property without its own follows. */
export const order = 151;

// EV-83: a property's own identity rules. A property with none (or one removed) reads as the org's
// (`inherited: true`), so it is not listed and apply creates its rules; --prune removes the override.
export const kind = {
  key: byProperty,
  label: (r) => String(r.property ?? r.propertyId),
  property: true,
  compare: ["priority", "limits", "sharedDeviceWeight"],
  async list(ctx, desired) {
    const out: Item[] = [];
    for (const p of propIds(ctx, desired)) {
      const j = (await ctx.call("GET", `identity/rules?propertyId=${enc(p)}`)) as {
        rules?: Item;
        inherited?: boolean;
      } | null;
      if (j?.rules && !j.inherited)
        out.push({ ...j.rules, name: p, propertyId: p });
    }
    return out;
  },
  create: (ctx, d) => saveRules(ctx, d),
  update: (ctx, d) => saveRules(ctx, d),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `identity/rules?propertyId=${enc(String(l.propertyId))}`)),
} satisfies Adapter;

/** JSON Schema of the `identityPropertyRules` key of the config file (schema/config.v1.json is generated from these). */
const { clusterCap: _org, ...perProperty } = orgRules.properties;

export const schema = {
  type: "array",
  description:
    "A property's own identity rules (EV-83): the rules of the property that observed an event decide its merge. A property without an entry follows `identityRules`.",
  items: {
    ...orgRules,
    anyOf: [{ required: ["property"] }, { required: ["propertyId"] }],
    properties: {
      property: { $ref: "#/$defs/propertyRef" },
      propertyId: { type: "string" },
      ...perProperty,
    },
  },
};
