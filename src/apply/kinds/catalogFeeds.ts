import { type Adapter, enc, feedKey, rowsOf, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 140;

const SETTINGS = ["format", "mode", "everyMinutes", "fieldMap"] as const;

// REC-3/4, RC-45: pull feeds keyed by catalog:url. A change of the other settings updates the feed
// in place (same id and hook token); a changed url is a different key, so a new feed.
export const kind = {
  after: ["catalog"],
  key: (i) => feedKey(i),
  label: (r) => feedKey(r),
  compare: [...SETTINGS],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "catalogs/feeds")).map((r) => ({
      ...r,
      name: feedKey(r),
    }));
  },
  create: async (ctx, d) => void (await ctx.call("POST", "catalogs/feeds", without(d, "name"))),
  async update(ctx, d, l) {
    const body = Object.fromEntries(
      SETTINGS.filter((k) => d[k] !== undefined).map((k) => [k, d[k]]),
    );
    // A removed fieldMap must clear the stored one, not be left out of the patch.
    if (d.fieldMap === undefined && l.fieldMap && Object.keys(l.fieldMap as object).length > 0)
      body.fieldMap = {};
    await ctx.call("PATCH", `catalogs/feeds?id=${enc(String(l.id))}`, body);
  },
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `catalogs/feeds?id=${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `catalogFeeds` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Catalog pull feeds (REC-3), keyed by catalog and url. A change of format, mode, everyMinutes or fieldMap updates the feed in place and keeps its change-hook token; a changed url is a new feed. The url may carry {lastRunAt} or {lastRunAtUnix} (path and query only, mode upsert) for a delta feed.",
  items: {
    type: "object",
    required: ["catalog", "url", "format"],
    additionalProperties: false,
    properties: {
      catalog: {
        type: "string",
        pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
      },
      url: {
        type: "string",
        pattern: "^https://",
      },
      format: {
        type: "string",
        enum: ["json", "csv", "product_xml"],
      },
      mode: {
        type: "string",
        enum: ["replace", "upsert"],
      },
      everyMinutes: {
        type: "integer",
        minimum: 5,
        maximum: 10080,
      },
      fieldMap: {
        type: "object",
        description:
          "Column mapping: item field (id, title, price, owner, ... or attributes.<name>) to the feed's source column; g: prefix and case are ignored.",
        maxProperties: 64,
        additionalProperties: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
  },
};
