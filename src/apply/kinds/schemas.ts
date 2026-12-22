import {
  type Adapter,
  bareField,
  type Ctx,
  enc,
  type Item,
  listScoped,
  orgOrProperty,
  pid,
  without,
} from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 50;

// Schemas are keyed by `<property|org>/<event name>` (EV-57) and upserted with PUT: the same event
// can have an org-wide schema and one of its own per property.
const body = (ctx: Ctx, d: Item) => {
  const propertyId = d.propertyId ?? (d.property ? pid(ctx, d) : undefined);
  return {
    ...without(d, "property", "name"),
    eventName: d.name,
    ...(propertyId ? { propertyId } : {}),
  };
};
/** The API fills in an empty `description` and `owner` and `required: false` on a field. */
const shorten = bareField(
  "jsonSchema",
  (k, v) =>
    ((k === "description" || k === "owner") && v === "") || (k === "required" && v === false),
);

export const kind = {
  key: orgOrProperty,
  view: shorten,
  list: async (ctx, desired) =>
    (await listScoped(ctx, "schemas", desired, (r) => String(r.name ?? r.eventName ?? r.id))).map(
      shorten,
    ),
  create: async (ctx, d) => void (await ctx.call("PUT", "schemas", body(ctx, d))),
  update: async (ctx, d) => void (await ctx.call("PUT", "schemas", body(ctx, d))),
  remove: async (ctx, l) =>
    void (await ctx.call(
      "DELETE",
      `schemas?event=${enc(l.name)}${l.propertyId ? `&propertyId=${enc(String(l.propertyId))}` : ""}`,
    )),
} satisfies Adapter;

/** JSON Schema of the `schemas` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name"],
    description: "Event schemas; name is the event name.",
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      property: {
        $ref: "#/$defs/propertyRef",
        description:
          "The property this schema is for (EV-57); without it the schema is org-wide. A property's own schema of an event replaces the org's for that property.",
      },
      propertyId: {
        type: "string",
        format: "uuid",
      },
      jsonSchema: {
        $ref: "#/$defs/json",
      },
      version: {
        type: "string",
      },
      interestContext: {
        enum: ["buy", "sell", "source", "none"],
        description:
          "Whose interest this event builds (MK-6): buy (the default), sell, source or none. Without it the vocabulary's own context applies.",
      },
    },
  },
};
