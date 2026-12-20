import { canonicalCatalogId } from "../../catalog-ids.generated.ts";
import { type Adapter, rest, sha } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 30;

export const kind = rest("destinations", {
  view(d) {
    // the API stores and answers the canonical catalog id, so an alias in the file must not plan an update
    const id = typeof d.catalogId === "string" ? canonicalCatalogId(d.catalogId) : d.catalogId;
    const c = d.config;
    if (!c || typeof c !== "object") return { ...d, catalogId: id };
    return {
      ...d,
      catalogId: id,
      config: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, sha(v)])),
    };
  },
}) satisfies Adapter;

/** JSON Schema of the `destinations` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name", "catalogId"],
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      catalogId: {
        type: "string",
      },
      config: {
        type: "object",
        description:
          "Fields named like secrets (apiKey, token, secret, password...) must be a secret reference.",
        additionalProperties: true,
      },
      enabled: {
        type: "boolean",
      },
      propertyIds: {
        type: "array",
        items: { type: "string", format: "uuid" },
        maxItems: 50,
        description:
          "Only events of these properties (ids of the organization) are delivered; omitted or empty = every property.",
      },
      environments: {
        type: "array",
        items: { type: "string", enum: ["dev", "staging", "prod"] },
        maxItems: 3,
        description:
          "Only events of properties in these environments are delivered; omitted or empty = every environment.",
      },
      filter: {
        type: "object",
        additionalProperties: true,
        description:
          'A condition over the event (at most 4096 bytes): {path, eq|ne|exists|absent|gt|lt|in|contains}, {not}, {all: []}, {any: []} or {audience: "<audience id or name>"}. Paths read name, property_id, subject, attributes, context and traits. An event that fails it is logged as filtered.',
      },
      maxAttempts: {
        type: "integer",
        minimum: 1,
        maximum: 64,
        description: "Failed attempts before a delivery is dead-lettered (default 33).",
      },
      maxAgeHours: {
        type: "integer",
        minimum: 1,
        maximum: 168,
        description: "Hours a delivery is retried after it was queued (default 24).",
      },
      ratePerSec: {
        type: "number",
        minimum: 0,
        maximum: 10000,
        description:
          "Requests per second sent to the destination; 0 or left out is unlimited. Protects one destination from a backlog.",
      },
    },
  },
};
