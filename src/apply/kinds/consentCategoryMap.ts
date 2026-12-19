import { type Adapter, perProperty } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 222;

type M = Record<string, string[]>;
/** Lower-cased categories, sorted targets: the form the API stores. */
const mapView = (m: unknown): M =>
  Object.fromEntries(
    Object.entries((m ?? {}) as M)
      .map(([c, ts]) => [c.trim().toLowerCase(), [...ts].sort()] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );

// CS-25: a property's map of a consent platform's category names to purposes or scopes.
export const kind = perProperty("consent/settings", "consent category map API (CS-25)", {
  // the GET answer carries the property's own map in categoryMap ({} = none: nothing to manage)
  read: (doc) =>
    doc.categoryMap && Object.keys(doc.categoryMap as object).length
      ? { categoryMap: mapView(doc.categoryMap) }
      : null,
  body: (d, p) => ({ propertyId: p, categoryMap: d.categoryMap ?? {} }),
  putPath: "consent/settings",
  view: (d) => ({ ...d, categoryMap: mapView(d.categoryMap) }),
}) satisfies Adapter;

/** JSON Schema of the `consentCategoryMap` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The category map of one property (CS-25): PUT /consent/settings replaces it. Maps a consent platform's category names to purposes or consent scopes; [] ignores a category. security is not a target. Sensitive (CFG-8).",
  items: {
    type: "object",
    required: ["categoryMap"],
    anyOf: [{ required: ["property"] }, { required: ["propertyId"] }],
    additionalProperties: false,
    properties: {
      property: { $ref: "#/$defs/propertyRef" },
      propertyId: { type: "string", format: "uuid" },
      categoryMap: {
        type: "object",
        maxProperties: 64,
        additionalProperties: {
          type: "array",
          maxItems: 8,
          items: { type: "string", minLength: 1 },
        },
      },
    },
  },
} as const;
