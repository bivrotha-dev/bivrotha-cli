import { type Adapter, byName, enc, rowsOf, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 146;

// AN-6, AJ-105: saved reports, identified by their name. `definition` is {kind, params} for a GET
// analytics route or {kind: "query", query} for a POST /analytics/query body; `schedule` delivers the
// result (attach: none | csv_link | csv); `tags` group and filter reports. A public share link is a
// secret shown once and is never part of the file.
export const kind = {
  key: byName,
  metaKind: "reports",
  // the report has its own description
  metaFields: ["labels"],
  compare: ["description", "definition", "schedule", "tags"],
  // the API stores attach "csv_link" when a schedule leaves it out, so a file that omits it is not a change
  view: (d) => {
    const s = d.schedule as Record<string, unknown> | null | undefined;
    return s && typeof s === "object" ? { ...d, schedule: { attach: "csv_link", ...s } } : d;
  },
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "analytics/reports")).map((r) => ({
      ...r,
      name: String(r.name),
    }));
  },
  create: async (ctx, d) =>
    void (await ctx.call("POST", "analytics/reports", {
      ...without(d, "property"),
      orgId: ctx.org,
    })),
  update: async (ctx, d, l) =>
    void (await ctx.call("PATCH", `analytics/reports/${enc(String(l.id))}`, {
      ...without(d, "property"),
      orgId: ctx.org,
    })),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `analytics/reports/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `reports` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Saved analytics reports (AN-6, AJ-105), identified by name: a definition (as POST /analytics/reports takes it), an optional schedule that delivers it (null: never), and tags.",
  items: {
    type: "object",
    required: ["name", "definition"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      description: { type: "string", maxLength: 2000 },
      definition: {
        type: "object",
        description:
          "{kind: series|funnel|retention|breakdown|paths|attribution|content|time-to-convert|ltv, params: {...}} or {kind: query, query: {...}}.",
        required: ["kind"],
      },
      tags: {
        type: "array",
        maxItems: 10,
        items: { type: "string", minLength: 1, maxLength: 40 },
        description: "Up to 10 tags; the dashboard groups reports by the first one.",
      },
      schedule: {
        type: ["object", "null"],
        description:
          "Delivery: cadence daily|weekly|monthly, hourUtc, weekday, channels (email or https webhook), attach none|csv_link|csv (default csv_link).",
        required: ["cadence", "channels"],
        properties: {
          cadence: { type: "string", enum: ["daily", "weekly", "monthly"] },
          hourUtc: { type: "integer", minimum: 0, maximum: 23 },
          weekday: { type: "integer", minimum: 0, maximum: 6 },
          attach: {
            type: "string",
            enum: ["none", "csv_link", "csv"],
            description:
              "csv_link adds a signed 7-day link to the CSV of the run; csv also attaches the file to emails (up to 5 MB).",
          },
          channels: {
            type: "array",
            minItems: 1,
            maxItems: 10,
            items: {
              type: "object",
              required: ["kind"],
              properties: {
                kind: { type: "string", enum: ["email", "webhook"] },
                to: { type: "string", format: "email" },
                url: { type: "string", pattern: "^https://" },
              },
            },
          },
        },
      },
    },
  },
};
