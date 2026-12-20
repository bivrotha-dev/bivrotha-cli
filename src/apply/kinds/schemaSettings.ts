import {
  type Adapter,
  type Ctx,
  type Item,
  listScoped,
  orgOrProperty,
  pid,
  schemaSettingsView,
} from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 250;

// EV-4 / EV-5 / EV-57 / CS-59: per event name (and optionally property), allowed schema changes,
// sensitive fields and the fields that describe an item. No delete route.

/** EV-60: renames and deprecations; a file that omits them says there are none, so apply clears what is stored. */
const lifecycle = (d: Record<string, unknown>) => ({
  deprecated: d.deprecated ?? null,
  aliases: d.aliases ?? [],
  fieldAliases: d.fieldAliases ?? {},
  deprecatedFields: d.deprecatedFields ?? {},
});

const put = async (ctx: Ctx, d: Item) => {
  const propertyId = d.propertyId ?? (d.property ? pid(ctx, d) : undefined);
  await ctx.call("PUT", "schemas/settings", {
    eventName: d.name,
    ...(propertyId ? { propertyId } : {}),
    ...schemaSettingsView(d),
    ...lifecycle(d),
  });
};

export const kind = {
  key: orgOrProperty,
  compare: [
    "compatibility",
    "sensitive",
    "subjectMatter",
    "interestSignal",
    "interestSignalByRole",
    "deprecated",
    "aliases",
    "fieldAliases",
    "deprecatedFields",
    "aspects",
  ],
  list: (ctx, desired) => listScoped(ctx, "schemas/settings", desired, (r) => String(r.eventName)),
  view: (d) => ({ ...d, ...schemaSettingsView(d), ...lifecycle(d) }),
  create: (ctx, d) => put(ctx, d),
  update: (ctx, d) => put(ctx, d),
} satisfies Adapter;

const deprecation = {
  type: "object",
  required: ["since"],
  additionalProperties: false,
  properties: {
    since: { type: "string", format: "date-time" },
    sunset: { type: "string", format: "date-time" },
    replacement: { type: "string" },
  },
};

/** JSON Schema of the `schemaSettings` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Per event name (EV-4, EV-5, CS-59): which schema changes are allowed, which attributes are sensitive (attribute -> purposes allowed to keep it) and which fields describe an item, not the person (subjectMatter: a sensitive word in them keeps the event and is not used for inference). `*` is the default row for every event and takes subjectMatter only. PUT /schemas/settings; there is no delete, so --prune leaves them.",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^(\\*|[a-z][a-z0-9_.]{0,63})$",
        description: "The event name, or * for the default row of every event.",
      },
      property: {
        $ref: "#/$defs/propertyRef",
        description:
          "The property these settings are for (EV-57); without it they are org-wide. A property's own row of an event replaces the org's for that property.",
      },
      propertyId: {
        type: "string",
        format: "uuid",
      },
      compatibility: {
        enum: ["none", "minor", "major"],
      },
      sensitive: {
        type: "object",
        propertyNames: {
          pattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}$",
        },
        additionalProperties: {
          type: "array",
          maxItems: 10,
          items: {
            type: "string",
          },
        },
      },
      subjectMatter: {
        type: "object",
        description:
          "Attribute path -> item. Top-level names or dotted paths; array items are written without an index (items.title).",
        propertyNames: {
          pattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}(\\.[A-Za-z_][A-Za-z0-9_]{0,63}){0,7}$",
        },
        additionalProperties: {
          enum: ["item"],
        },
      },
      interestSignal: {
        enum: ["none", "weak", "normal", "strong"],
        default: "normal",
        description:
          "How much events of this name build interest (PF-18). none keeps the event and builds no interest, session or action (a listing created by a seller, a crosspost sent); weak is a quarter of the weight, strong double.",
      },
      deprecated: {
        ...deprecation,
        type: ["object", "null"],
        description:
          "EV-60: the event is on its way out. Senders get a deprecated warning from since; after sunset the use follows the schema mode. replacement names what to send instead.",
      },
      aliases: {
        type: "array",
        maxItems: 20,
        items: { type: "string", pattern: "^[a-z][a-z0-9_.]{0,127}$" },
        description:
          "EV-60: old event names that now mean this event. The edge stores them under this name and warns renamed:use_<name>, so old app builds keep working.",
      },
      fieldAliases: {
        type: "object",
        maxProperties: 50,
        description:
          "EV-60: old attribute -> new attribute, moved by the edge when the new one is absent.",
        propertyNames: { pattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}$" },
        additionalProperties: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}$" },
      },
      deprecatedFields: {
        type: "object",
        maxProperties: 50,
        description: "EV-60: attributes on their way out, each with since, sunset and replacement.",
        propertyNames: { pattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}$" },
        additionalProperties: deprecation,
      },
      aspects: {
        enum: ["auto", "explicit", "off", null],
        default: null,
        description:
          "How this event's fields are read as aspects (PF-38): auto, explicit (full keys and x-aspect fields only) or off. null follows the property's aspectsMode.",
      },
      interestSignalByRole: {
        type: "object",
        maxProperties: 20,
        description:
          "interestSignal per context.role. Roles staff and support build no interest unless set here.",
        propertyNames: {
          pattern: "^[a-z][a-z0-9_]{0,31}$",
        },
        additionalProperties: {
          enum: ["none", "weak", "normal", "strong"],
        },
      },
    },
  },
};
