import { type Adapter, enc, rest, without } from "./_lib.ts";

/** Position in the apply order. A new kind picks a free number. */
export const order = 1400;

// OP-102: a property group is a named label selector. Its members follow the labels of the
// properties (a `properties` entry's `labels`), so the groups are applied after the properties.
// Changing `isolateProfiles` of a group with data is refused by the API (409 group_has_profiles).
export const kind = rest("property-groups", {
  compare: ["selector", "isolateProfiles"],
  update: async (ctx, d, l) =>
    void (await ctx.call("PATCH", `property-groups/${enc(String(l.id))}`, without(d, "property"))),
}) satisfies Adapter;

/** JSON Schema of the `propertyGroups` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Property groups (OP-102): a named label selector over the org's properties, which makes a grant scope, a usage dimension, an alert filter and, with isolateProfiles, an identity space. Members follow the labels.",
  items: {
    type: "object",
    required: ["name", "selector"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 80 },
      selector: {
        type: "string",
        minLength: 1,
        maxLength: 500,
        description: "The label selector, e.g. `brand=acme` or `brand=acme,tier!=gold`.",
      },
      isolateProfiles: {
        type: "boolean",
        description:
          "The group's properties are one identity space: its people are never merged with another group's. Refused once a member holds events.",
      },
    },
  },
};
