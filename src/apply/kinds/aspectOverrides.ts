import { allRows } from "./_item.ts";
import { type Adapter, type Ctx, enc, type Item, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 296;

const FIELDS = [
  "disabled",
  "label",
  "purposes",
  "explicitConsent",
  "halfLifeDays",
  "extraValues",
  "valueAliases",
  "inferable",
] as const;

const path = (key: unknown) => `aspects/${enc(String(key))}/override`;
// PUT replaces the whole override: what the file states is all there is
const put = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("PUT", path(d.name), without(d, "name", "property")));

// PF-29: this org's changes to the standard aspects (turn one off, relabel it, change its purposes or
// whether it needs explicit consent). Identified by the aspect key. Sensitive: an override can change
// the consent basis of an aspect.
export const kind = {
  key: (i) => String(i.name),
  compare: [...FIELDS],
  async list(ctx) {
    const out: Item[] = [];
    for (const a of await allRows(ctx, "aspects?overridden=true&limit=200")) {
      const o = a.override as Record<string, unknown> | null | undefined;
      if (o && typeof o === "object")
        out.push({
          ...Object.fromEntries(
            FIELDS.filter((f) => o[f] !== undefined && o[f] !== null).map((f) => [f, o[f]]),
          ),
          name: String(a.key),
        });
    }
    return out;
  },
  create: put,
  update: put,
  remove: async (ctx, l) => void (await ctx.call("DELETE", path(l.name))),
} satisfies Adapter;

/** JSON Schema of the `aspectOverrides` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "This org's overrides of standard aspects, identified by the aspect key (`name`, e.g. demographics.age_band). PUT /aspects/{key}/override replaces the whole override, so a field the file leaves out is back to the standard value. Sensitive (CFG-8): an override can change the consent basis of an aspect.",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, description: "The aspect key." },
      disabled: { type: "boolean", description: "Turn the aspect off for this org." },
      label: { type: "string", minLength: 1, maxLength: 200 },
      purposes: {
        type: "array",
        minItems: 1,
        items: {
          enum: [
            "security",
            "analytics",
            "personalization_site",
            "personalization_network",
            "network_contribution",
            "network_linking",
            "measurement",
            "advertising",
            "data_licensing",
          ],
        },
      },
      explicitConsent: { type: "boolean" },
      halfLifeDays: { type: "integer", minimum: 1, maximum: 3650 },
      extraValues: {
        type: "array",
        maxItems: 100,
        items: { type: "string", pattern: "^[a-z0-9_]{1,64}$" },
      },
      valueAliases: {
        type: "object",
        additionalProperties: { type: "string", minLength: 1, maxLength: 64 },
      },
      inferable: { type: "boolean" },
    },
  },
};
