import { type Adapter, byName, type Ctx, enc, type Item, rowsOf, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 147;

/** Report name -> id. */
async function idsByName(ctx: Ctx): Promise<Map<string, string>> {
  return new Map(
    rowsOf(await ctx.call("GET", "analytics/reports")).map((r) => [String(r.name), String(r.id)]),
  );
}

/** The body of a write: `reports` (names) become `reportIds`, in the file's order. */
async function body(ctx: Ctx, d: Item) {
  const ids = await idsByName(ctx);
  const reportIds = ((d.reports ?? []) as string[]).map((n) => {
    const id = ids.get(n) ?? (/^[0-9a-f-]{36}$/i.test(n) ? n : undefined);
    if (!id) throw new Error(`dashboards "${d.name}": no report named "${n}"`);
    return id;
  });
  return { ...without(d, "reports", "property"), reportIds, orgId: ctx.org };
}

// AN-6, AJ-105: dashboards, each an ordered group of saved reports, identified by name; `overrides`
// replaces the range, time zone and property of every report. Public links are never part of the file.
export const kind = {
  key: byName,
  // reports are written first, then the dashboards that name them
  after: ["reports"],
  compare: ["description", "reports", "overrides"],
  async list(ctx) {
    const names = new Map([...(await idsByName(ctx))].map(([n, id]) => [id, n]));
    return rowsOf(await ctx.call("GET", "analytics/dashboards")).map((r) => ({
      ...r,
      name: String(r.name),
      reports: ((r.reportIds ?? []) as string[]).map((id) => names.get(id) ?? id),
    }));
  },
  create: async (ctx, d) =>
    void (await ctx.call("POST", "analytics/dashboards", await body(ctx, d))),
  update: async (ctx, d, l) =>
    void (await ctx.call("PATCH", `analytics/dashboards/${enc(String(l.id))}`, await body(ctx, d))),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `analytics/dashboards/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `dashboards` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Analytics dashboards (AN-6, AJ-105), identified by name: an ordered group of saved reports, with an optional range, time zone and property for all of them. Reports are named, not given by id; define them under `reports`.",
  items: {
    type: "object",
    required: ["name", "reports"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      description: { type: "string", maxLength: 2000 },
      reports: {
        type: "array",
        minItems: 1,
        maxItems: 24,
        items: { type: "string", minLength: 1 },
        description: "Report names, in the order they appear.",
      },
      overrides: {
        type: "object",
        additionalProperties: false,
        properties: {
          from: {
            type: "string",
            description: "YYYY-MM-DD, an ISO date-time, -30d, -12h, today or now.",
          },
          to: { type: "string" },
          timezone: {
            type: "string",
            description: "An IANA time zone name, for example Europe/Oslo.",
          },
          propertyId: { type: "string", format: "uuid" },
          viewerCanChange: {
            type: "boolean",
            description:
              "A reader of the public link may send their own from, to, timezone and propertyId.",
          },
        },
      },
    },
  },
};
