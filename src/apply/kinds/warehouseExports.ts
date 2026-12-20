import {
  type Adapter,
  byName,
  connectionIds,
  EXPORT_DESIGN,
  enc,
  exportCreate,
  rowsOf,
  stable,
} from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 210;

/** What a change replaces the export for: the shared design plus the file layout (IN-53). */
const DESIGN = [...EXPORT_DESIGN, "partition"] as const;

// PRO-13 / WH-2: scheduled exports (profiles, events, audience membership, consent receipts).
export const kind = {
  after: ["warehouseConnections"],
  key: byName,
  compare: [...DESIGN, "active"],
  async list(ctx) {
    const names = new Map([...(await connectionIds(ctx))].map(([n, id]) => [id, n]));
    return rowsOf(await ctx.call("GET", "warehouse/exports")).map((r) => ({
      ...r,
      name: String(r.name),
      connection: names.get(String(r.connectionId)) ?? r.connectionId,
    }));
  },
  create: exportCreate,
  // Only `active` can change in place; any design change replaces the export (the next run
  // starts from the beginning of the dataset).
  async update(ctx, d, l) {
    const same = DESIGN.every((k) => d[k] === undefined || stable(d[k]) === stable(l[k]));
    if (!same) {
      await ctx.call("DELETE", `warehouse/exports/${enc(String(l.id))}`);
      return exportCreate(ctx, d);
    }
    await ctx.call("PATCH", `warehouse/exports/${enc(String(l.id))}`, {
      active: d.active ?? true,
    });
  },
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `warehouse/exports/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `warehouseExports` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Scheduled warehouse exports (PRO-13, WH-2): profiles, events, audience membership or consent receipts to a warehouse connection. Only `active` changes in place; any other change replaces the export.",
  items: {
    type: "object",
    required: ["name", "connection", "dataset"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        minLength: 1,
        maxLength: 80,
      },
      connection: {
        type: "string",
        description: "Name or id of a warehouseConnections item.",
      },
      dataset: {
        enum: ["events", "profiles", "audience_membership", "consent_receipts", "event_changes", "prediction_scores"],
      },
      format: {
        enum: ["ndjson.gz", "csv", "parquet"],
        default: "ndjson.gz",
      },
      partition: {
        enum: ["none", "dt"],
        description:
          "File layout: `dt` (the API default for a new export) writes <prefix>/<dataset>/dt=YYYY-MM-DD/..., one UTC day per file; `none` writes <prefix>/<dataset>/.... Left out, an existing export keeps its layout. Changing it replaces the export.",
      },
      prefix: {
        type: "string",
        maxLength: 200,
        pattern: "^[A-Za-z0-9._\\-/]*$",
      },
      purpose: {
        $ref: "#/$defs/purpose",
        default: "analytics",
      },
      intervalSeconds: {
        type: "integer",
        minimum: 300,
        maximum: 604800,
        default: 3600,
      },
      active: {
        type: "boolean",
        default: true,
      },
    },
  },
};
