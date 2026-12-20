import type { Adapter, Ctx, Item } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 92;

const FIELDS = ["groupMinCohort", "tz", "weekStart"] as const;

const live = async (ctx: Ctx) =>
  ((await ctx.call("GET", "analytics/settings")) ?? {}) as Record<string, unknown>;

/** What the file names goes in the body; what it leaves out keeps its value on the server. */
const put = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("PUT", "analytics/settings", {
    orgId: ctx.org,
    ...Object.fromEntries(FIELDS.filter((k) => d[k] !== undefined).map((k) => [k, d[k]])),
  }));

// AJ-89, AJ-90, MK-10: the org-wide analytics settings, one document: the zone days, weeks and
// months are cut in, the first day of the week and the smallest group-scoped cohort.
export const kind = {
  singleton: true,
  key: () => "default",
  label: () => "default",
  compare: [...FIELDS],
  async list(ctx) {
    const r = await live(ctx);
    return [{ name: "default", ...Object.fromEntries(FIELDS.map((k) => [k, r[k]])) }];
  },
  create: put,
  update: put,
} satisfies Adapter;

/** JSON Schema of the `analyticsSettings` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  additionalProperties: false,
  description:
    "Org-wide analytics settings (one document; a map). `tz` is the IANA zone days, weeks and months are cut in when a request names none (default UTC), `weekStart` the first day of the week in weekly buckets, `groupMinCohort` the fewest people a group-scoped answer may be about (2 to 1000, default 10). What a file leaves out keeps its value.",
  properties: {
    tz: { type: "string", minLength: 1, maxLength: 64 },
    weekStart: { type: "string", enum: ["monday", "sunday"] },
    groupMinCohort: { type: "integer", minimum: 2, maximum: 1000 },
  },
};
