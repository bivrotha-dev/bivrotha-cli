import { type Adapter, enc, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 142;

// RC-41: the organisation's catalog synonyms, one item per term (compared without case).
type K = Record<string, unknown>;
const terms = (v: unknown): string[] => [...((v ?? []) as string[])].sort();
const view = (d: K): K => ({
  term: String(d.term).trim().toLowerCase(),
  expandsTo: terms(d.expandsTo),
});

export const kind = {
  key: (i) => String(i.term ?? i.name),
  label: (raw) => String(raw.term),
  check(raw) {
    if (typeof raw.term !== "string" || !raw.term.trim())
      throw new Error("catalogSynonyms: term is required (a string)");
    if (String(raw.term) !== String(raw.term).trim().toLowerCase())
      throw new Error(
        `catalogSynonyms: term "${raw.term}" must be lower case without surrounding space`,
      );
    if (!Array.isArray(raw.expandsTo) || raw.expandsTo.length === 0)
      throw new Error(`catalogSynonyms: ${raw.term} needs expandsTo (1-10 terms)`);
  },
  compare: ["term", "expandsTo"],
  async list(ctx) {
    const items: K[] = [];
    let cursor: string | undefined;
    do {
      const j = (await ctx.call(
        "GET",
        `catalogs/synonyms?limit=100${cursor ? `&cursor=${enc(cursor)}` : ""}`,
      )) as { items?: unknown[]; nextCursor?: string | null } | null;
      items.push(...rowsOf(j?.items ?? []));
      cursor = j?.nextCursor ?? undefined;
    } while (cursor);
    return items.map((r) => ({ ...view(r), name: String(r.term) }));
  },
  view: (d) => ({ ...view(d), name: String(d.term) }),
  create: async (ctx, d) =>
    void (await ctx.call("PUT", "catalogs/synonyms", { [String(d.term)]: terms(d.expandsTo) })),
  update: async (ctx, d) =>
    void (await ctx.call("PUT", "catalogs/synonyms", { [String(d.term)]: terms(d.expandsTo) })),
  remove: async (ctx, l) =>
    void (await ctx.call("PUT", "catalogs/synonyms", { [String(l.term)]: null })),
} satisfies Adapter;

/** JSON Schema of the `catalogSynonyms` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The synonyms of the organisation's catalogs (RC-41): when an item's title, category, brand or attribute holds every word of `term`, the words of `expandsTo` count too when the item is mapped. Expansions do not chain. Removing an item deletes the synonym.",
  items: {
    type: "object",
    required: ["term", "expandsTo"],
    additionalProperties: false,
    properties: {
      term: { type: "string", minLength: 1, maxLength: 64 },
      expandsTo: {
        type: "array",
        minItems: 1,
        maxItems: 10,
        items: { type: "string", minLength: 1, maxLength: 64 },
      },
    },
  },
} as const;
