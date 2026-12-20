import { type Adapter, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order: before `computedTraits`, so a trait the file defines itself wins over the set's. */
export const order = 199;

// MK-92: the installable sets of computed traits (listing_priors, conversation_signals). Applying a
// set installs it with merge=true (POST /computed-traits/sets/{name}), so a trait the org edited or
// lists under `computedTraits` keeps its definition. A set counts as installed when the org has
// every trait of it.
export const kind = {
  key: (i) => String(i.name),
  compare: ["version"],
  async list(ctx, desired) {
    const want = new Map(desired.map((d) => [String(d.name), d]));
    return rowsOf(await ctx.call("GET", "computed-traits/sets")).flatMap((r) => {
      const name = String(r.name);
      const traits = Array.isArray(r.traits) ? r.traits.length : -1;
      if (r.installedVersion === null || r.installedVersion === undefined) return [];
      if (r.installedTraits !== traits) return [];
      // a file that names no version follows the newest one: nothing to compare then
      const v = want.get(name)?.version === undefined ? r.version : r.installedVersion;
      return [{ name, version: v } as Item];
    });
  },
  create: (ctx, d) => install(ctx, d),
  update: (ctx, d) => install(ctx, d),
} satisfies Adapter;

const install = async (ctx: Parameters<Adapter["create"]>[0], d: Item) => {
  const v = d.version === undefined ? "" : `&version=${enc(String(d.version))}`;
  await ctx.call("POST", `computed-traits/sets/${enc(d.name)}?merge=true${v}`);
};

/** JSON Schema of the `computedTraitSets` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Installable sets of computed traits (MK-92): applying installs the set with merge, so traits the org already has or lists under `computedTraits` keep their definitions. Removing a set from the file removes nothing.",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: { type: "string", enum: ["listing_priors", "conversation_signals"] },
      version: {
        type: "integer",
        minimum: 1,
        description: "The set version; default the newest.",
      },
    },
  },
};
