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

/**
 * What a change replaces the export for: the shared design, the file layout (IN-53) and what a
 * profile row holds (PF-109). The contract version moves in place (PF-111).
 */
const DESIGN = [
  ...EXPORT_DESIGN,
  "partition",
  "include",
  "includeDerived",
  "csvFormulaGuard",
  "kinds",
] as const;

// PRO-13 / WH-2: scheduled exports (profiles, events, audience membership, consent receipts).
export const kind = {
  after: ["warehouseConnections"],
  key: byName,
  compare: [...DESIGN, "active", "contractVersion"],
  async list(ctx) {
    const names = new Map([...(await connectionIds(ctx))].map(([n, id]) => [id, n]));
    return rowsOf(await ctx.call("GET", "warehouse/exports")).map((r) => ({
      ...r,
      name: String(r.name),
      connection: names.get(String(r.connectionId)) ?? r.connectionId,
      contractVersion: (r.contract as { version?: number } | undefined)?.version,
    }));
  },
  create: exportCreate,
  // Only `active` and `contractVersion` change in place; any design change replaces the export
  // (the next run starts from the beginning of the dataset).
  async update(ctx, d, l) {
    const same = DESIGN.every((k) => d[k] === undefined || stable(d[k]) === stable(l[k]));
    if (!same) {
      await ctx.call("DELETE", `warehouse/exports/${enc(String(l.id))}`);
      return exportCreate(ctx, d);
    }
    await ctx.call("PATCH", `warehouse/exports/${enc(String(l.id))}`, {
      active: d.active ?? true,
      ...(d.contractVersion !== undefined ? { contractVersion: d.contractVersion } : {}),
    });
  },
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `warehouse/exports/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `warehouseExports` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Scheduled warehouse exports (PRO-13, WH-2): profiles, events, audience membership, consent receipts or the change feed (profile_changes) to a warehouse connection. Only `active` and `contractVersion` change in place; any other change replaces the export.",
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
        enum: [
          "events",
          "profiles",
          "audience_membership",
          "consent_receipts",
          "event_changes",
          "identity_changes",
          "prediction_scores",
          "identity_links",
          "groups",
          "group_memberships",
          "preferences",
          "preference_history",
          "refunds",
          "recommendation_events",
          "flag_exposures",
          "destination_deliveries",
          "catalog_items",
          "deletions",
          "profile_changes",
        ],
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
      include: {
        type: "array",
        description:
          "profiles only: the sections each row holds (traits, aspects, preferences, interests, segments, predictions, computed, state, identities, consent, activity, affinities). Left out: traits, preferences, identities, consent, activity. Values from the network are never written. Changing it replaces the export.",
        items: {
          enum: [
            "traits",
            "aspects",
            "preferences",
            "interests",
            "segments",
            "predictions",
            "computed",
            "state",
            "identities",
            "consent",
            "activity",
            "affinities",
          ],
        },
        uniqueItems: true,
      },
      kinds: {
        type: "array",
        description:
          "profile_changes only: the change kinds to export, such as consent_changed or state_changed (the kinds of the change feed). Left out, every kind. The dataset keeps the feed past the 7 days it keeps itself. Changing it replaces the export.",
        items: { type: "string" },
        uniqueItems: true,
        maxItems: 40,
      },
      includeDerived: {
        type: "boolean",
        description:
          "profiles only: also write values the platform worked out (class C). Default false. Changing it replaces the export.",
      },
      contractVersion: {
        type: "integer",
        minimum: 1,
        description:
          "The column contract the files follow (GET /warehouse/exports/contracts). Left out, a new export takes the dataset's current version and an existing one keeps its own. Changed, the export moves to the new version from its next run.",
      },
      csvFormulaGuard: {
        type: "boolean",
        description:
          "CSV, contract version 2 and later: prefix a text cell that starts with = + - @ tab or CR with an apostrophe. Default true; turn off for a load into a warehouse. Changing it replaces the export.",
      },
    },
  },
};
