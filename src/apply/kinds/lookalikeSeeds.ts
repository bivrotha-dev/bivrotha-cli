import { type Adapter, type Ctx, enc, type Item, rowsOf, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 149;

/** The id a seed gets when the file gives none: the slug of its name (seedSlug in the app). */
export const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64) || "seed";

/** Audience name -> id. */
async function audienceIds(ctx: Ctx): Promise<Map<string, string>> {
  return new Map(
    rowsOf(await ctx.call("GET", "audiences")).map((r) => [String(r.name), String(r.id)]),
  );
}

/** The body of POST /lookalike/seeds: `audience: <name>` becomes `source: audience` and its id as `ref`. */
async function body(ctx: Ctx, d: Item) {
  const o: Record<string, unknown> = { ...without(d, "audience", "property"), id: key(d) };
  if (d.audience !== undefined) {
    const id = (await audienceIds(ctx)).get(String(d.audience));
    if (!id)
      throw new Error(`lookalikeSeeds "${d.name}": no audience named "${String(d.audience)}"`);
    o.source = "audience";
    o.ref = id;
  }
  if (o.source === undefined || o.ref === undefined)
    throw new Error(`lookalikeSeeds "${d.name}": give source and ref, or audience`);
  return o;
}
const key = (i: Item) => String(i.id ?? slug(i.name));

// RC-61: lookalike seeds, identified by their id (the slug of the name when the file gives none). A
// seed is built nightly from an audience, a list or a predicate; POST with an id that exists replaces
// it, so create and update are one call. The built-in best_customers seed is not the file's.
export const kind = {
  key,
  label: (r) => String(r.id ?? slug(String(r.name))),
  after: ["audiences"],
  compare: ["source", "ref", "audience", "unit", "groupKind"],
  async list(ctx) {
    const names = new Map([...(await audienceIds(ctx))].map(([n, id]) => [id, n]));
    return rowsOf(await ctx.call("GET", "lookalike/seeds"))
      .filter((r) => r.builtIn !== true)
      .map((r) => ({
        ...r,
        name: String(r.name),
        // the audience a seed was made from, by name, so a file can say `audience: vips`
        ...(r.source === "audience" && names.has(String(r.ref))
          ? { audience: names.get(String(r.ref)) }
          : {}),
      }));
  },
  create: async (ctx, d) => void (await ctx.call("POST", "lookalike/seeds", await body(ctx, d))),
  update: async (ctx, d) => void (await ctx.call("POST", "lookalike/seeds", await body(ctx, d))),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `lookalike/seeds/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `lookalikeSeeds` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Lookalike seeds, identified by `id` (default: the slug of the name). Give `audience: <name>` for an audience, or `source` and `ref` for an audience id, a list or a predicate. A seed needs at least 50 members and is built nightly; best_customers is built in.",
  items: {
    type: "object",
    required: ["name"],
    anyOf: [{ required: ["audience"] }, { required: ["source", "ref"] }],
    additionalProperties: false,
    properties: {
      id: { type: "string", pattern: "^[a-z0-9_]{1,64}$" },
      name: { type: "string", minLength: 1, maxLength: 120 },
      audience: { type: "string", description: "An audience of the file or the org, by name." },
      source: { enum: ["segment", "audience", "list", "predicate"] },
      ref: {
        type: ["string", "object"],
        description: "The audience id, the list, or a v2 predicate definition.",
      },
      unit: { enum: ["person", "group"] },
      groupKind: { type: "string", pattern: "^[a-z][a-z0-9_]{0,31}$" },
    },
  },
};
