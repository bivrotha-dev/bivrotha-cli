import { type Adapter, type Ctx, connectorKey, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order: right after `connectors`, whose sources it configures. */
export const order = 111;

type Rules = Record<string, unknown>;

const rulesOf = (v: unknown): Rules =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rules) : {};

/** What a source that lists nothing has: no rules, unknown types dropped, the catalog's own trust and consent basis. */
const view = (d: Record<string, unknown>) => ({
  inbound: rulesOf(d.inbound),
  unmapped: String(d.unmapped ?? "drop"),
});

/**
 * One PATCH: the rules of the file replace the source's (a rule the file no longer lists goes as null,
 * because the route merges), and the optional trust and consent basis only when the file names them.
 */
const patch = async (ctx: Ctx, d: Item, live?: Item): Promise<void> => {
  const want = rulesOf(d.inbound);
  const inbound: Rules = { ...want };
  for (const k of Object.keys(rulesOf(live?.inbound))) if (!(k in want)) inbound[k] = null;
  await ctx.call("PATCH", `connectors/${enc(String(d.connector))}/${enc(String(d.sourceKey))}`, {
    orgId: ctx.org,
    inbound,
    unmapped: String(d.unmapped ?? "drop"),
    ...(typeof d.trustPersonId === "boolean" ? { trustPersonId: d.trustPersonId } : {}),
    ...(d.consentBasis !== undefined ? { consentBasis: d.consentBasis } : {}),
    ...(Array.isArray(d.reads) ? { reads: d.reads } : {}),
  });
};

export const kind = {
  key: connectorKey,
  label: connectorKey,
  after: ["connectors"],
  compare: ["inbound", "unmapped", "trustPersonId", "consentBasis", "reads"],
  view: (d) => ({ ...d, ...view(d) }),
  async list(ctx) {
    // the list answers a source's envelope settings under `settings` (inbound, unmapped, trustPersonId...)
    return rowsOf(await ctx.call("GET", "connectors"))
      .filter((r) => !r.disabled)
      .map((r) => ({ ...r, ...((r.settings as Rules | undefined) ?? {}) }))
      .filter(
        (r) => Object.keys(rulesOf(r.inbound)).length > 0 || (r.unmapped ?? "drop") !== "drop",
      )
      .map((r) => ({ ...r, name: connectorKey(r), ...view(r) }));
  },
  create: (ctx, d) => patch(ctx, d),
  update: (ctx, d, live) => patch(ctx, d, live),
  // the source stays; its rules and unmapped policy go back to none and drop
  remove: (ctx, live) => patch(ctx, { ...live, inbound: {}, unmapped: "drop" }, live),
} satisfies Adapter;

const rule = {
  type: "object",
  required: ["event"],
  additionalProperties: false,
  properties: {
    event: {
      type: "string",
      pattern: "^[a-z][a-z0-9_]{0,63}$",
      description: "The Bivrotha event the type becomes.",
    },
    identify: {
      type: "boolean",
      description: "Also identify the person (the sender vouches for the person id).",
    },
    traits: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "The data key whose object is written as profile traits.",
    },
    interests: {
      type: "array",
      maxItems: 10,
      items: { type: "string", minLength: 1, maxLength: 64 },
      description: "Data keys whose values become interests.",
    },
    preferences: {
      type: "boolean",
      description:
        "Needs `traits`. Each answer whose key names a preference definition of the tenant (or size, brand, category, price_band, condition, locale) is stored as the person's stated preference; the other keys stay traits. channel_*, paused_until, hidden_*, followed_*, wearers, aspects and topics always stay traits.",
    },
  },
};

/** JSON Schema of the `connectorInbound` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The inbound mapping of a signed-envelope source (IN-42): which of the sender's types become which events, and what happens to a type no rule takes. Identity is connector/sourceKey; the source itself is registered under `connectors`. A rule the file does not list is removed from the source; a source removed from this list goes back to no rules and unmapped drop.",
  items: {
    type: "object",
    required: ["connector", "sourceKey"],
    additionalProperties: false,
    properties: {
      connector: {
        type: "string",
        description:
          "A signed-envelope integration id from the catalog, or envelope for an organization's own entry.",
      },
      sourceKey: { type: "string", minLength: 1, maxLength: 253 },
      inbound: {
        type: "object",
        maxProperties: 200,
        description:
          "Rules by type, written <object>.<verb> (lower case), e.g. order.created. At most 200.",
        propertyNames: { pattern: "^[a-z0-9][a-z0-9_]{0,63}\\.[a-z0-9][a-z0-9_.]{0,63}$" },
        additionalProperties: rule,
      },
      unmapped: {
        enum: ["drop", "keep"],
        default: "drop",
        description:
          "drop: a type no rule takes is counted and ignored. keep: it becomes the event <object>_<verb> with attributes.source_type, up to 200 distinct names per source per day.",
      },
      trustPersonId: {
        type: "boolean",
        description:
          "true: person.id is the shared person key and the account id. false: it is scoped to this source. Unset leaves the source's setting alone. Changing it splits or joins profiles from the next event on.",
      },
      consentBasis: {
        enum: ["stored", "source_attested"],
        description:
          "stored: only stored consent grants purposes. source_attested: the source's own word is consent (needs approval and is audited). Unset leaves it alone.",
      },
      reads: {
        type: "array",
        maxItems: 1,
        items: { enum: ["panel"] },
        description:
          "Support chat integrations only: [panel] lets the source read a person's panel with its own secret (IN-77); [] turns the read off. Unset leaves it alone.",
      },
    },
  },
};
