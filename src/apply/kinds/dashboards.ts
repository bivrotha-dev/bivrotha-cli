import { type Adapter, byName, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order; after the reports (146) it lists. */
export const order = 147;

/** The ids of the named reports, in the order given (a uuid is taken as it is). */
async function reportIds(ctx: Parameters<Adapter["create"]>[0], names: unknown): Promise<string[]> {
  const live = rowsOf(await ctx.call("GET", "analytics/reports"));
  return (Array.isArray(names) ? names : []).map((n) => {
    const ref = String(n);
    if (/^[0-9a-f-]{36}$/i.test(ref)) return ref;
    const hit = live.find((r) => r.name === ref);
    if (!hit) throw new Error(`dashboard: unknown report "${ref}"`);
    return String(hit.id);
  });
}

const body = async (ctx: Parameters<Adapter["create"]>[0], d: Item) => ({
  orgId: ctx.org,
  name: d.name,
  ...(d.description === undefined ? {} : { description: d.description }),
  reportIds: await reportIds(ctx, d.reports),
  ...(d.overrides === undefined ? {} : { overrides: d.overrides }),
});

// AN-6, AJ-105: dashboards keyed by name. `reports` lists saved reports by name (or id) in order;
// `overrides` replaces the range, time zone and property of every report. Public links are never
// part of the file.
export const kind = {
  after: ["reports"],
  key: byName,
  compare: ["description", "reports", "overrides"],
  async list(ctx) {
    const reports = rowsOf(await ctx.call("GET", "analytics/reports"));
    return rowsOf(await ctx.call("GET", "analytics/dashboards")).map((r) => ({
      ...r,
      name: String(r.name),
      reports: ((r.reportIds as string[] | undefined) ?? []).map(
        (id) => (reports.find((x) => x.id === id)?.name as string | undefined) ?? id,
      ),
    }));
  },
  create: async (ctx, d) => void (await ctx.call("POST", "analytics/dashboards", await body(ctx, d))),
  update: async (ctx, d, l) =>
    void (await ctx.call(
      "PATCH",
      `analytics/dashboards/${enc(String(l.id))}`,
      await body(ctx, d),
    )),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `analytics/dashboards/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `dashboards` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Dashboards (AN-6, AJ-105), keyed by name: saved reports in order behind one page, with an optional range, time zone and property for all of them.",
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
        items: { type: "string" },
        description: "Saved reports by name (or id), in display order.",
      },
      overrides: {
        type: "object",
        additionalProperties: false,
        properties: {
          from: { type: "string", description: "YYYY-MM-DD, an ISO date-time, -30d, -12h, today or now." },
          to: { type: "string" },
          timezone: { type: "string", description: "An IANA time zone name, for example Europe/Oslo." },
          propertyId: { type: "string", format: "uuid" },
          viewerCanChange: {
            type: "boolean",
            description: "A reader of the public link may send their own from, to, timezone and propertyId.",
          },
        },
      },
    },
  },
};
