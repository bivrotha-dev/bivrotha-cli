import { type Adapter, byName, type Ctx, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 120;

// Section 8: catalog definitions (item fields, feeds) as config.
/** The sell-through score setting in the form both sides compare: the horizon has its default (MK-38). */
const sellScore = (s: unknown) => {
  const v = (s ?? {}) as { enabled?: unknown; horizonDays?: unknown };
  return { enabled: Boolean(v.enabled), horizonDays: Number(v.horizonDays ?? 30) };
};
/**
 * RC-62: the declared vector spaces in the form both sides compare (the API adds the item count,
 * the model and the last endpoint run, which are not config; a client space's metric defaults to
 * cosine, an endpoint space's input to every field).
 */
const spaces = (v: unknown) => {
  if (!v || typeof v !== "object") return undefined;
  return Object.fromEntries(
    Object.entries(v as Record<string, Record<string, unknown>>).map(([name, s]) => [
      name,
      {
        dim: s.dim,
        source: s.source,
        metric: s.metric ?? "cosine",
        ...(s.source === "endpoint"
          ? {
              url: s.url,
              secretRef: s.secretRef,
              input: s.input ?? ["image", "title", "description"],
            }
          : {}),
      },
    ]),
  );
};
const body = (d: Item) => ({
  name: d.name,
  description: d.description ?? "",
  ...(d.vector ? { vector: d.vector } : {}),
  ...(d.vectors ? { vectors: d.vectors } : {}),
  ...(d.sellScore === undefined ? {} : { sellScore: sellScore(d.sellScore) }),
  // RC-21, RC-23: left out keeps the stored value
  ...(d.soldRetentionDays === undefined ? {} : { soldRetentionDays: d.soldRetentionDays }),
  ...(d.stockFromEvents === undefined ? {} : { stockFromEvents: d.stockFromEvents }),
  // MK-73, MK-76: left out keeps the stored value
  ...(d.soldOnPurchase === undefined ? {} : { soldOnPurchase: d.soldOnPurchase }),
  ...(d.soldEvents === undefined ? {} : { soldEvents: d.soldEvents }),
  ...(d.retainUnavailableDays === undefined
    ? {}
    : { retainUnavailableDays: d.retainUnavailableDays }),
  ...(d.externalSignalWeight === undefined ? {} : { externalSignalWeight: d.externalSignalWeight }),
  ...(d.externalSaveWeight === undefined ? {} : { externalSaveWeight: d.externalSaveWeight }),
  // MK-39: left out keeps the stored value (default auto)
  ...(d.pairLevel === undefined ? {} : { pairLevel: d.pairLevel }),
  // MK-39: the key of an item without a productKey; left out keeps the stored value
  ...(d.groupFallback === undefined ? {} : { groupFallback: d.groupFallback }),
  // RC-38: left out keeps the stored value (default 0.5)
  ...(d.replaceMaxDeleteShare === undefined
    ? {}
    : { replaceMaxDeleteShare: d.replaceMaxDeleteShare }),
  // RC-113: both or neither; left out keeps the stored derivation
  ...(d.derivedFrom === undefined ? {} : { derivedFrom: d.derivedFrom, groupBy: d.groupBy }),
});

/** RC-63: the stated map becomes the catalog's whole manual map; left out keeps the stored one. */
const putComplements = async (ctx: Ctx, d: Item) => {
  if (d.complements === undefined) return;
  await ctx.call("PUT", "catalogs/complements", {
    catalog: d.name,
    map: d.complements,
    mode: "replace",
  });
};

export const kind = {
  key: byName,
  compare: [
    "description",
    "vector",
    "vectors",
    "sellScore",
    "soldRetentionDays",
    "stockFromEvents",
    "soldOnPurchase",
    "soldEvents",
    "retainUnavailableDays",
    "externalSignalWeight",
    "externalSaveWeight",
    "pairLevel",
    "groupFallback",
    "replaceMaxDeleteShare",
    "derivedFrom",
    "groupBy",
    "complements",
  ],
  async list(ctx) {
    const rows = rowsOf(await ctx.call("GET", "catalogs"));
    // RC-63: the manual complement map of each catalog (the learned pairs are not config)
    const maps = await Promise.all(
      rows.map(async (r) => {
        const got = (await ctx.call(
          "GET",
          `catalogs/complements?catalog=${enc(String(r.name))}`,
        )) as {
          map?: Record<string, string[]>;
        } | null;
        return got?.map ?? {};
      }),
    );
    return rows.map((r, i) => {
      // the API adds a coverage count to the declared vector space: it is not config
      const { coverage: _, ...vector } = (r.vector ?? {}) as Record<string, unknown>;
      return {
        ...r,
        name: String(r.name),
        vector: r.vector ? vector : undefined,
        vectors: spaces(r.vectors),
        complements: maps[i],
        // the live setting also carries status, auc and examples, which are not configuration
        ...(r.sellScore === undefined ? {} : { sellScore: sellScore(r.sellScore) }),
      };
    });
  },
  view: (d) => ({
    ...d,
    ...(d.sellScore === undefined ? {} : { sellScore: sellScore(d.sellScore) }),
    ...(d.vectors === undefined ? {} : { vectors: spaces(d.vectors) }),
  }),
  // PUT upserts by name.
  create: async (ctx, d) => {
    await ctx.call("PUT", "catalogs", body(d));
    await putComplements(ctx, d);
  },
  // PUT without `vector` keeps the declaration, so a vector removed from config is a DELETE of
  // the declaration and its vectors (the items stay); dropping it from config is the same as asking.
  update: async (ctx, d, live) => {
    await ctx.call("PUT", "catalogs", body(d));
    await putComplements(ctx, d);
    if (!d.vector && live.vector) await ctx.call("DELETE", `catalogs/vectors?name=${enc(d.name)}`);
  },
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
      vector: {
        type: "object",
        description:
          "Item vector space (MK-40): your own embeddings, sent as `vector` on catalog items. Changing it while items hold vectors is refused (409 vector_declared).",
        required: ["name", "dimensions", "metric"],
        additionalProperties: false,
        properties: {
          name: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,63}$" },
          dimensions: { type: "integer", minimum: 8, maximum: 1024 },
          metric: { type: "string", enum: ["cosine", "dot", "l2"] },
        },
      },
      vectors: {
        type: "object",
        maxProperties: 4,
        description:
          "Up to 4 named vector spaces (RC-62): client (you send `vectors.<name>` on items), computed (Bivrotha embeds the item's words) or endpoint (fetched from your https embedding endpoint). Not together with `vector`. Changing or removing a space that holds vectors is refused (409 vector_space_locked); empty it first with PUT /catalogs?resetVectors=<name>.",
        propertyNames: { pattern: "^[a-z][a-z0-9_]{0,31}$" },
        additionalProperties: {
          type: "object",
          required: ["dim", "source"],
          additionalProperties: false,
          properties: {
            dim: { type: "integer", minimum: 8, maximum: 1024 },
            source: { type: "string", enum: ["client", "computed", "endpoint"] },
            metric: { type: "string", enum: ["cosine", "dot", "l2"] },
            url: { type: "string", maxLength: 2048 },
            secretRef: { type: "string", pattern: "^[a-z][a-z0-9_.-]{0,63}$" },
            input: {
              type: "array",
              minItems: 1,
              items: { type: "string", enum: ["image", "title", "description"] },
            },
          },
        },
      },
      soldRetentionDays: {
        type: "integer",
        minimum: 1,
        maximum: 365,
        description:
          "Days a sold or ended item stays as a tombstone (readable, usable as an anchor, never recommended) before the catalog job deletes it. Default 90.",
      },
      stockFromEvents: {
        type: "boolean",
        description:
          "Default false. When true, a server-authenticated purchase, order_completed or inventory_sold event lowers the stock of the items it names; an item at stock 0 becomes sold.",
      },
      soldOnPurchase: {
        type: "boolean",
        description:
          "MK-73, default false. When true, a live event named in soldEvents sent with server credentials and effects all (never a browser's, an import's, a test or a duplicate) lowers the stock of the items it names when it is accepted; an item at stock 0 (none set counts as one unit) becomes sold and leaves every recommend answer from the next call.",
      },
      soldEvents: {
        type: "array",
        minItems: 1,
        maxItems: 20,
        items: { type: "string", minLength: 1, maxLength: 128 },
        description:
          'MK-73: the event names that count as a sale for soldOnPurchase. Default ["purchase"].',
      },
      retainUnavailableDays: {
        type: "integer",
        minimum: 0,
        maximum: 365,
        description:
          "MK-73: days a row a replace, replace feed run or warehouse delete would delete stays as an unavailable item (never recommended, still an anchor of similar) before the catalog job deletes it. Default 90; 0 deletes at once.",
      },
      externalSignalWeight: {
        type: "number",
        minimum: 0,
        maximum: 5,
        description:
          "MK-76: how much views and saves reported by another system (PUT /catalogs/items/signals) count in popular and trending. Default 0.25; 0 leaves ranking as if none were reported.",
      },
      externalSaveWeight: {
        type: "number",
        minimum: 0,
        maximum: 100,
        description: "MK-76: how many views one reported save is worth in popular. Default 3.",
      },
      pairLevel: {
        type: "string",
        enum: ["auto", "item", "group"],
        description:
          "Default auto. Which level viewed_together, bought_together, for_you, popular_in_segment and lookalike count at: auto reads what people did with the item and, where it has none, with the items of its product group (productKey, else the same brand and category); item reads the item only; group reads the product group first.",
      },
      groupFallback: {
        type: "object",
        description:
          "The key an item without a productKey takes in this catalog (MK-39): fields (1-6 of brand, category, owner, attributes.<key>) joined, plus the price band when priceBands is set. An item whose fields are all empty has no fallback key. Unset: the brand, the top of the category path and the best taxonomy node. Changing it recomputes the keys of the catalog's items.",
        required: ["fields"],
        additionalProperties: false,
        properties: {
          fields: {
            type: "array",
            minItems: 1,
            maxItems: 6,
            uniqueItems: true,
            items: {
              type: "string",
              pattern: "^(brand|category|owner|attributes\\.[A-Za-z0-9_-]{1,64})$",
            },
          },
          priceBands: {
            type: ["array", "null"],
            maxItems: 20,
            items: { type: "number", minimum: 0 },
            description: "Ascending upper bounds of the price bands; null for none.",
          },
        },
      },
      complements: {
        type: "object",
        maxProperties: 500,
        description:
          "RC-63: the categories that complete a look, as the manual map of PUT /catalogs/complements: a category path prefix (`Tops`, `Tops > Shirts`) to the 1-20 category path prefixes that go with it, best first. Matched without regard to case on whole ` > ` segments; the longest key wins. The strategy `complements` ranks the items of those categories. Replaces the whole manual map of the catalog; left out keeps the stored one. Learned pairs are not config.",
        additionalProperties: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: { type: "string", minLength: 1, maxLength: 512 },
        },
      },
      replaceMaxDeleteShare: {
        type: "number",
        minimum: 0,
        maximum: 1,
        description:
          "Default 0.5. The share of a catalog of 20 items or more that a replace (session commit, single-request replace or feed run) may delete without force; a bigger one is refused with 409 replace_would_delete_too_much.",
      },
      derivedFrom: {
        type: "string",
        pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
        description:
          "RC-113: makes this catalog one item per group of the items of this catalog (which must exist and not be derived itself), rebuilt by the catalog job within 15 minutes of a change. Needs groupBy. Changing it empties the catalog and rebuilds it.",
      },
      groupBy: {
        type: "string",
        pattern: "^(owner|brand|category|attributes\\.[a-z0-9_]{1,64})$",
        description:
          "RC-113: the field of the source items whose value is a group: owner, brand, category or attributes.<key>. Needs derivedFrom.",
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
