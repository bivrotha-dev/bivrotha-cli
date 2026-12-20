import { type Adapter, enc, feedKey, rowsOf, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 140;

const SETTINGS = [
  "format",
  "mode",
  "layout",
  "everyMinutes",
  "fieldMap",
  "alertAfterFailures",
  "maxDeleteShare",
] as const;

// REC-3/4, RC-45: pull feeds keyed by catalog:url. A change of the other settings updates the feed
// in place (same id and hook token); a changed url is a different key, so a new feed. RC-43: the
// request headers go in by ${env:...} reference, are sealed server-side and never read back, so they
// are sent on create and with an update that has a reason of its own, and are not compared.
export const kind = {
  after: ["catalog"],
  key: (i) => feedKey(i),
  label: (r) => feedKey(r),
  compare: [...SETTINGS],
  writeOnly: ["headers"],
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
    if (d.headers !== undefined) body.headers = d.headers;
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
    "Catalog pull feeds (REC-3), keyed by catalog and url. A change of format, mode, layout, everyMinutes, fieldMap, headers, alertAfterFailures or maxDeleteShare updates the feed in place and keeps its change-hook token; a changed url is a new feed. The url may carry {lastRunAt} or {lastRunAtUnix} (path and query only, mode upsert) for a delta feed.",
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
      layout: {
        type: "string",
        enum: ["single", "index"],
        description:
          "single: url is the file. index: url returns the part files (JSON {parts:[{url}]} or one https url per line, at most 1000).",
      },
      headers: {
        type: "object",
        description:
          "Request headers sent with every fetch (at most 10), for example Authorization. Values only by reference (${env:NAME}); they are sealed server-side and never read back, so they are not compared.",
        maxProperties: 10,
        propertyNames: { pattern: "^[A-Za-z0-9-]{1,64}$" },
        additionalProperties: { type: "string", minLength: 1, maxLength: 4096 },
      },
      alertAfterFailures: {
        type: "integer",
        minimum: 1,
        maximum: 100,
        description: "Failed runs in a row before the catalog_feed_failing alert (default 3).",
      },
      maxDeleteShare: {
        type: "number",
        minimum: 0,
        maximum: 1,
        description:
          "Mode replace: a run that would delete a larger share of a catalog of 20 items or more is paused (default 0.5).",
      },
    },
  },
};
