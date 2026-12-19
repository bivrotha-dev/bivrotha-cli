import { type Adapter, enc, rest, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 180;

// WH-1: encrypted, self-serve warehouse connections; credentials go in by ${env:...} reference.
// Secret values are sealed server-side and never listed back, so only driver and config are compared.
export const kind = rest("warehouse/connections", {
  compare: ["driver", "config"],
  writeOnly: ["secrets"],
  // PUT /{id} only rotates secrets; a driver or config change replaces the connection
  // (the API refuses the delete with 409 while a model or export still uses it).
  async update(ctx, d, l) {
    await ctx.call("DELETE", `warehouse/connections/${enc(String(l.id))}`);
    await ctx.call("POST", "warehouse/connections", without(d, "property"));
  },
}) satisfies Adapter;

/** JSON Schema of the `warehouseConnections` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Encrypted warehouse connections (WH-1). Secret values only by reference; they are sealed server-side and never read back, so only driver and config are compared. A driver or config change replaces the connection.",
  items: {
    type: "object",
    required: ["name", "driver", "secrets"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        minLength: 1,
        maxLength: 80,
      },
      driver: {
        enum: ["postgres", "mysql", "bigquery", "snowflake", "databricks", "s3", "gcs", "azure"],
      },
      config: {
        type: "object",
        description: "Non-secret settings (bucket, region, project, dataset, warehouse...).",
        additionalProperties: {
          type: "string",
          maxLength: 512,
        },
      },
      secrets: {
        type: "object",
        description: "Secret name -> ${env:...} / ${file:...} / ${vault:...} reference.",
        additionalProperties: {
          $ref: "#/$defs/secretRef",
        },
      },
    },
  },
};
