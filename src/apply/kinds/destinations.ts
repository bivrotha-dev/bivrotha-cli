import { canonicalCatalogId } from "../../catalog-ids.generated.ts";
import { type Adapter, rest, rowsOf, sha } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 30;

/** Defaults of the health thresholds (IN-17), so a file that names one compares equal to what the API answers. */
const HEALTH_DEFAULTS = { failingAfter: 20, pauseAfter: 200, degradedRate: 0.05 };
const THRESHOLDS = Object.keys(HEALTH_DEFAULTS);

export const kind = rest("destinations", {
  /** The API answers `health` with its state next to the thresholds; only the thresholds are managed by a file. */
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "destinations")).map((r) => {
      const h = r.health as Record<string, unknown> | undefined;
      return {
        ...r,
        name: String(r.name ?? r.id),
        ...(h ? { health: Object.fromEntries(THRESHOLDS.map((k) => [k, h[k]])) } : {}),
      };
    });
  },
  view(d) {
    // the API stores and answers the canonical catalog id, so an alias in the file must not plan an update
    const id = typeof d.catalogId === "string" ? canonicalCatalogId(d.catalogId) : d.catalogId;
    const c = d.config;
    // the API answers the object entries of `events` as `changeFilters` and keeps the names in `events`
    const rest = Array.isArray(d.events) ? splitEvents(d.events, d.changeFilters) : {};
    const health =
      d.health && typeof d.health === "object"
        ? { health: { ...HEALTH_DEFAULTS, ...(d.health as object) } }
        : {};
    if (!c || typeof c !== "object") return { ...d, ...rest, catalogId: id, ...health };
    return {
      ...d,
      ...rest,
      catalogId: id,
      ...health,
      config: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, sha(v)])),
    };
  },
}) satisfies Adapter;

const path = { type: "string", minLength: 1, maxLength: 256 };
const scalar = { type: ["string", "number", "boolean"] };
const modifiers = {
  default: scalar,
  cast: { type: "string", enum: ["string", "number", "integer", "boolean"] },
  hash: { type: "string", enum: ["sha256", "sha256_normalized"] },
};
const source = {
  from: path,
  value: scalar,
  template: { type: "string", minLength: 1, maxLength: 1024 },
};
const itemRule = {
  oneOf: [
    path,
    { type: "object", properties: { ...source, ...modifiers }, additionalProperties: false },
  ],
};
const fieldRule = {
  oneOf: [
    path,
    {
      type: "object",
      description:
        "Exactly one source: from (a path), value (a constant), template ({{ traits.first_name }}) or each (a list path, with map); default, cast and hash may be added.",
      properties: {
        ...source,
        each: path,
        map: { type: "object", additionalProperties: itemRule },
        ...modifiers,
      },
      additionalProperties: false,
    },
  ],
};
const bodyTree = { type: "object", additionalProperties: true };

function splitEvents(events: unknown[], changeFilters: unknown) {
  const names = events.filter((e) => typeof e === "string");
  const objects = events.filter((e) => e && typeof e === "object");
  const filters = [...(Array.isArray(changeFilters) ? changeFilters : []), ...objects];
  return { events: names, ...(filters.length ? { changeFilters: filters } : {}) };
}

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
      changeFilters: {
        type: "array",
        maxItems: 100,
        description:
          "The object entries of `events` written on their own: {kind, name, key, crosses, direction}.",
        items: {
          type: "object",
          required: ["kind"],
          additionalProperties: false,
          properties: {
            kind: {
              type: "string",
              enum: ["score_moved", "interest_crossed", "preference_changed"],
            },
            name: { type: "string" },
            key: { type: "string" },
            crosses: { type: "number", exclusiveMinimum: 0, maximum: 1 },
            direction: { type: "string", enum: ["up", "down", "either"] },
          },
        },
      },
      events: {
        type: "array",
        maxItems: 100,
        items: {
          anyOf: [
            { type: "string" },
            {
              type: "object",
              required: ["kind"],
              additionalProperties: false,
              properties: {
                kind: {
                  type: "string",
                  enum: ["score_moved", "interest_crossed", "preference_changed"],
                },
                name: { type: "string" },
                key: { type: "string" },
                crosses: { type: "number", exclusiveMinimum: 0, maximum: 1 },
                direction: { type: "string", enum: ["up", "down", "either"] },
              },
            },
          ],
        },
        description:
          "Event names to deliver (a trailing * is a prefix; omitted or empty = every event). A profile change kind named here delivers every change of that kind; an object {kind, name, key, crosses, direction} delivers only the changes that meet it, e.g. {kind: score_moved, name: likely_to_churn, crosses: 0.7}.",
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
      events: {
        type: "array",
        items: { type: "string" },
        description: "Only events with these names are delivered; omitted or empty = every event.",
      },
      fieldMap: {
        type: "object",
        additionalProperties: fieldRule,
        description: "Delivered attribute -> a source path, or a rule object.",
      },
      eventMap: {
        type: "object",
        additionalProperties: { type: "string" },
        description: "Event name -> the event name delivered.",
      },
      template: {
        type: "object",
        description:
          "The request of an http.template destination; credentials are {{ secret.<name> }} references.",
        required: ["url", "purpose"],
        additionalProperties: false,
        properties: {
          method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
          url: { type: "string", pattern: "^https://", minLength: 9, maxLength: 2048 },
          headers: { type: "object", additionalProperties: { type: "string", maxLength: 2048 } },
          auth: {
            type: "object",
            required: ["type"],
            additionalProperties: false,
            properties: {
              type: { type: "string", enum: ["none", "bearer", "basic", "header", "query"] },
              token: { type: "string" },
              username: { type: "string" },
              password: { type: "string" },
              name: { type: "string" },
              value: { type: "string" },
            },
          },
          body: bodyTree,
          bodies: { type: "object", additionalProperties: bodyTree },
          batch: {
            type: "object",
            additionalProperties: false,
            properties: {
              size: { type: "integer", minimum: 1, maximum: 1000 },
              key: { type: "string", maxLength: 128 },
            },
          },
          ratePerSec: { type: "number", minimum: 0, maximum: 1000 },
          purpose: { type: "string", minLength: 1, maxLength: 64 },
        },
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
      health: {
        type: "object",
        additionalProperties: false,
        description:
          "When the destination counts as failing and when it pauses (events are then held up to 72 hours instead of dead-lettered). Left out: failingAfter 20, pauseAfter 200, degradedRate 0.05. Warehouse and streaming destinations never pause.",
        properties: {
          failingAfter: { type: "integer", minimum: 1, maximum: 10000 },
          pauseAfter: {
            type: "integer",
            minimum: 0,
            maximum: 100000,
            description: "0 never pauses; at least failingAfter.",
          },
          degradedRate: { type: "number", exclusiveMinimum: 0, maximum: 1 },
        },
      },
    },
  },
};
