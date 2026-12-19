import {
  type Adapter,
  byName,
  enc,
  modelCreate,
  modelRemove,
  pid,
  rowsOf,
  without,
} from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 190;

export const kind = {
  after: ["warehouseConnections"],
  key: byName,
  property: true,
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "warehouse/models")).map((r) => ({
      ...r,
      name: String(r.name),
    }));
  },
  create: modelCreate,
  // PUT keeps the id and run history; the server resets the watermark only when keys change.
  async update(ctx, d, l) {
    await ctx.call("PUT", `warehouse/models/${enc(String(l.id))}`, {
      ...without(d, "property", "id"),
      propertyId: pid(ctx, d),
    });
  },
  remove: modelRemove,
} satisfies Adapter;

/** JSON Schema of the `warehouseModels` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description: "Warehouse sync models. A change replaces the model.",
  items: {
    type: "object",
    required: ["name", "driver", "query", "primaryKey", "mapping"],
    anyOf: [
      {
        required: ["property"],
      },
      {
        required: ["propertyId"],
      },
    ],
    properties: {
      name: {
        type: "string",
        maxLength: 80,
      },
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
      },
      driver: {
        enum: ["postgres", "mysql", "bigquery", "snowflake", "databricks"],
      },
      connectionId: {
        type: "string",
        description:
          "A self-serve warehouse connection (warehouseConnections) with sealed credentials.",
      },
      dsnEnv: {
        type: "string",
        pattern: "^BV_WH_[A-Z0-9_]+$",
        deprecated: true,
        description:
          "Deprecated operator-only env var; refused unless the operator enables it. Use connectionId.",
      },
      query: {
        type: "string",
        maxLength: 20000,
      },
      primaryKey: {
        type: "array",
        items: {
          type: "string",
        },
        minItems: 1,
      },
      watermarkColumn: {
        type: "string",
      },
      intervalSeconds: {
        type: "integer",
        minimum: 60,
        maximum: 604800,
      },
      mapping: {
        type: "object",
        properties: {
          subjectColumn: {
            type: "string",
          },
          accountColumn: {
            type: "string",
          },
          timeColumn: {
            type: "string",
          },
          eventPrefix: {
            type: "string",
            maxLength: 80,
          },
          purposes: {
            type: "array",
            minItems: 1,
            items: {
              $ref: "#/$defs/purpose",
            },
          },
          catalog: {
            type: "string",
            pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
            description:
              "Catalog source (REC-3): rows become items of this catalog (single primaryKey column = item id) instead of events.",
          },
          attributes: {
            type: "object",
            additionalProperties: {
              type: "string",
              pattern: "^[A-Za-z][A-Za-z0-9_.-]{0,79}$",
            },
            description:
              "Column to event attribute rename. When set, only the listed columns are sent, under the given names; when absent, every column is sent under its own name.",
          },
          schemaVersion: {
            type: "integer",
            minimum: 1,
            maximum: 1000000,
            description: "The schema version stamped on each event. Default 1.",
          },
        },
        anyOf: [
          {
            required: ["catalog"],
          },
          {
            required: ["subjectColumn", "purposes"],
          },
        ],
      },
    },
  },
};
