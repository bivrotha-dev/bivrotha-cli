import { type Adapter, enc, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 141;

// RC-41: the organisation's category map, one item per category path. The category as the config
// spells it is the identity; the API compares paths without case, spacing or `>` spacing.
type K = Record<string, unknown>;
const sortedNodes = (n: unknown): Record<string, number> =>
  Object.fromEntries(
    Object.entries((n ?? {}) as Record<string, number>).sort(([a], [b]) => a.localeCompare(b)),
  );
const view = (d: K): K => ({ category: d.category, nodes: sortedNodes(d.nodes) });

export const kind = {
  key: (i) => String(i.category ?? i.name),
  label: (raw) => String(raw.category),
  check(raw) {
    if (typeof raw.category !== "string" || !raw.category.trim())
      throw new Error(
        "catalogCategoryMap: category is required (a path such as `Shoes > Running`)",
      );
    if (!raw.nodes || typeof raw.nodes !== "object" || Array.isArray(raw.nodes))
      throw new Error(`catalogCategoryMap: ${raw.category} needs nodes ({node: weight}, up to 5)`);
  },
  compare: ["category", "nodes"],
  async list(ctx) {
    const items: K[] = [];
    let cursor: string | undefined;
    do {
      const j = (await ctx.call(
        "GET",
        `catalogs/category-map?limit=100${cursor ? `&cursor=${enc(cursor)}` : ""}`,
      )) as { items?: unknown[]; nextCursor?: string | null } | null;
      items.push(...rowsOf(j?.items ?? []));
      cursor = j?.nextCursor ?? undefined;
    } while (cursor);
    return items.map((r) => ({ ...view(r), name: String(r.category) }));
  },
  view: (d) => ({ ...view(d), name: String(d.category) }),
  create: async (ctx, d) =>
    void (await ctx.call("PUT", "catalogs/category-map", {
      [String(d.category)]: sortedNodes(d.nodes),
    })),
  update: async (ctx, d) =>
    void (await ctx.call("PUT", "catalogs/category-map", {
      [String(d.category)]: sortedNodes(d.nodes),
    })),
  remove: async (ctx, l) =>
    void (await ctx.call("PUT", "catalogs/category-map", { [String(l.category)]: null })),
} satisfies Adapter;

/** JSON Schema of the `catalogCategoryMap` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The category map of the organisation's catalogs (RC-41): a category path as items spell it maps to up to 5 shared taxonomy nodes (or your own private/<key>/<value> nodes) with weights. An item at or below the path takes them when it is written or re-mapped (`bivrotha catalogs remap <name>`). Removing an item deletes the entry; stored items keep their taxonomy until they are re-mapped.",
  items: {
    type: "object",
    required: ["category", "nodes"],
    additionalProperties: false,
    properties: {
      category: {
        type: "string",
        minLength: 1,
        maxLength: 256,
        description: "A path such as `Trading Cards > Pokemon`.",
      },
      nodes: {
        type: "object",
        minProperties: 1,
        maxProperties: 5,
        additionalProperties: { type: "number", exclusiveMinimum: 0, maximum: 1 },
        description: "Node id -> weight in (0, 1].",
      },
    },
  },
} as const;
