import { type Adapter, perProperty } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 231;

type Conv = { event: string; valueAttr?: string | null; primary?: boolean };

/** The list as the API answers it: the primary is marked (the first when none is) and no null value field. */
const normal = (list: Conv[]): Conv[] => {
  const marked = list.findIndex((c) => c.primary);
  return list.map((c, i) => ({
    event: c.event,
    ...(c.valueAttr ? { valueAttr: c.valueAttr } : {}),
    primary: i === (marked < 0 ? 0 : marked),
  }));
};

// MK-54: the conversion events of one property, in order.
export const kind = {
  ...perProperty("analytics/conversions", "Conversion events API (MK-54)", {
    // a property on the built-in list has no list of its own: nothing to compare
    read: (doc) =>
      doc.builtIn === true ? null : { conversions: normal((doc.conversions as Conv[]) ?? []) },
    body: (d, propertyId) => ({ propertyId, conversions: (d.conversions as Conv[]) ?? [] }),
    view: (d) => ({ ...d, conversions: normal((d.conversions as Conv[]) ?? []) }),
  }),
} satisfies Adapter;

/** JSON Schema of the `conversions` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The events that count as a conversion for one property (MK-54), in order; one is primary (the first when none is marked). PUT /analytics/conversions replaces the list and rewrites the stored conversions of the last 90 days. A property with no entry keeps the built-in list.",
  items: {
    type: "object",
    anyOf: [{ required: ["property", "conversions"] }, { required: ["propertyId", "conversions"] }],
    additionalProperties: false,
    properties: {
      property: { $ref: "#/$defs/propertyRef" },
      propertyId: { type: "string", format: "uuid" },
      conversions: {
        type: "array",
        minItems: 1,
        maxItems: 20,
        items: {
          type: "object",
          required: ["event"],
          additionalProperties: false,
          properties: {
            event: { type: "string", minLength: 1, maxLength: 120 },
            valueAttr: { type: ["string", "null"], maxLength: 120 },
            primary: { type: "boolean" },
          },
        },
      },
    },
  },
} as const;
