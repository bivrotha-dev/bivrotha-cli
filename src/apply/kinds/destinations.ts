import { canonicalCatalogId } from "../../catalog-ids.generated.ts";
import { type Adapter, rest, sha } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 30;

export const kind = rest("destinations", {
  view(d) {
    // the API stores and answers the canonical catalog id, so an alias in the file must not plan an update
    const id = typeof d.catalogId === "string" ? canonicalCatalogId(d.catalogId) : d.catalogId;
    const c = d.config;
    // the API answers the object entries of `events` as `changeFilters` and keeps the names in `events`
    const rest = Array.isArray(d.events) ? splitEvents(d.events, d.changeFilters) : {};
    if (!c || typeof c !== "object") return { ...d, ...rest, catalogId: id };
    return {
      ...d,
      ...rest,
      catalogId: id,
      config: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, sha(v)])),
    };
  },
}) satisfies Adapter;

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
      filter: {
        type: "object",
        additionalProperties: true,
        description:
          'A condition over the event (at most 4096 bytes): {path, eq|ne|exists|absent|gt|lt|in|contains}, {not}, {all: []}, {any: []} or {audience: "<audience id or name>"}. Paths read name, property_id, subject, attributes, context and traits. An event that fails it is logged as filtered.',
      },
    },
  },
};
