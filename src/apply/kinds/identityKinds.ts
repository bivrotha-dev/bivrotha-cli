import { type Adapter, byName, enc, type Item } from "./_lib.ts";

/** Position in the apply order: before anything that sends events with these kinds. */
export const order = 290;

// MK-56: the org's own identifier kinds. A kind is saved by name; removing one is refused (409
// kind_in_use) while ids of it are stored, which apply reports as the error.
const body = (d: Item) => ({
  name: d.name,
  label: d.label ?? "",
  mayMerge: d.mayMerge ?? false,
  verifiedOnly: d.verifiedOnly ?? true,
  limitPerProfile: d.limitPerProfile ?? null,
  normalize: d.normalize ?? "exact",
});

export const kind = {
  key: byName,
  compare: ["label", "mayMerge", "verifiedOnly", "limitPerProfile", "normalize"],
  async list(ctx) {
    const j = (await ctx.call("GET", "identity/kinds")) as { kinds?: Item[] } | null;
    return (j?.kinds ?? []).map((r) => ({
      name: r.name,
      label: r.label ?? "",
      mayMerge: r.mayMerge,
      verifiedOnly: r.verifiedOnly,
      limitPerProfile: r.limitPerProfile ?? null,
      normalize: r.normalize,
    }));
  },
  create: async (ctx, d) => void (await ctx.call("PUT", "identity/kinds", body(d))),
  update: async (ctx, d) => void (await ctx.call("PUT", "identity/kinds", body(d))),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `identity/kinds?name=${enc(String(l.name))}`)),
} satisfies Adapter;

/** JSON Schema of the `identityKinds` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Your own identifier kinds (MK-56): ids such as member_id that events carry in subject.identifiers.",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: { type: "string", pattern: "^[a-z][a-z0-9_]{0,31}$" },
      label: { type: "string", maxLength: 120 },
      mayMerge: {
        type: "boolean",
        description:
          "Two profiles holding the same id may merge (the identity rules must list external_id). Default false.",
      },
      verifiedOnly: {
        type: "boolean",
        description: "Only a value sent with verified: true may merge profiles. Default true.",
      },
      limitPerProfile: { type: ["integer", "null"], minimum: 1, maximum: 10000 },
      normalize: { enum: ["exact", "lower", "digits"] },
    },
  },
};
