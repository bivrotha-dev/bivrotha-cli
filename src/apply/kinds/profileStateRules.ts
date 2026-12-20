import { type Adapter, type Ctx, enc, type Item, pid } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 256;

const text = (v: unknown) => (v === undefined || v === null || v === "" ? null : String(v).trim());
const scopeOf = (i: Record<string, unknown>) => text(i.propertyId ?? i.property) ?? "org";

interface View {
  source?: string;
  stored?: { lifecycle?: object; intent?: object };
}
const live = (name: string, v: View, extra: Record<string, unknown>): Item => ({
  ...extra,
  name,
  lifecycle: v.stored?.lifecycle ?? {},
  intent: v.stored?.intent ?? {},
});

const put = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("PUT", "profiles/state-rules", {
    orgId: ctx.org,
    ...(d.propertyId || d.property ? { property: pid(ctx, d) } : {}),
    lifecycle: d.lifecycle ?? {},
    intent: d.intent ?? {},
  }));

// PF-4: the rules behind the `intent` and `lifecycle` states, per org and per property. A scope's
// rules are all stored together (PUT replaces them), so an item lists every field it changes.
export const kind = {
  key: (i) => scopeOf(i),
  label: (i) => scopeOf(i),
  compare: ["lifecycle", "intent"],
  view: (d) => ({ ...d, lifecycle: d.lifecycle ?? {}, intent: d.intent ?? {} }),
  async list(ctx, desired) {
    const out: Item[] = [];
    const org = (await ctx.call("GET", "profiles/state-rules")) as View | null;
    if (org?.source === "org") out.push(live("org", org, {}));
    const wanted = new Set<string>();
    for (const d of desired)
      if (d.propertyId || d.property)
        try {
          wanted.add(pid(ctx, d));
        } catch {
          // a property created by this same apply has no rules yet
        }
    for (const p of wanted) {
      const v = (await ctx.call("GET", `profiles/state-rules?property=${enc(p)}`)) as View | null;
      if (v?.source === "property") out.push(live(p, v, { propertyId: p }));
    }
    return out;
  },
  create: put,
  update: put,
  remove: async (ctx, l) =>
    void (await ctx.call(
      "DELETE",
      l.propertyId
        ? `profiles/state-rules?property=${enc(String(l.propertyId))}`
        : "profiles/state-rules",
    )),
} satisfies Adapter;

const days = { type: "integer", minimum: 1, maximum: 366 };
const events = {
  type: "array",
  maxItems: 50,
  items: { type: "string", minLength: 1, maxLength: 200 },
};
const nullableEvents = { ...events, minItems: 1 };

/** JSON Schema of the `profileStateRules` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Intent and lifecycle rules (PF-4): which events decide the `intent` (browse, research, compare, purchase_ready) and `lifecycle` (new, returning, engaged, lapsing) of a profile, and over what window. PUT /profiles/state-rules per item; an item without `property` is the org's rules, one with it replaces the org's for that property wholesale. A field left out takes the default (GET /profiles/state-rules shows them). Deleting an item and pruning restores the next level up.",
  items: {
    type: "object",
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        description: "Display name in the plan; defaults to the property or `org`.",
      },
      property: {
        $ref: "#/$defs/propertyRef",
        description: "The property these rules are for; without it they are the org's.",
      },
      propertyId: {
        type: "string",
        format: "uuid",
      },
      lifecycle: {
        type: "object",
        additionalProperties: false,
        properties: {
          lapsingAfterDays: days,
          newMaxSessions: { type: "integer", minimum: 0, maximum: 1000 },
          engagedMinSessions: { type: "integer", minimum: 1, maximum: 100000 },
          engagedWithinDays: days,
          sessionEvents: { ...nullableEvents, type: ["array", "null"] },
          activityEvents: { ...nullableEvents, type: ["array", "null"] },
        },
      },
      intent: {
        type: "object",
        additionalProperties: false,
        properties: {
          windowDays: days,
          purchaseReadyEvents: events,
          compareEvents: events,
          researchEvents: events,
          viewEvents: events,
          researchMinViews: { type: "integer", minimum: 1, maximum: 1000 },
        },
      },
    },
  },
};
