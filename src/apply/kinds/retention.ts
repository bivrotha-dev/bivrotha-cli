import { type Adapter, type Ctx, enc, type Item, pid } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 225;

const PURPOSES = [
  "personalization",
  "analytics",
  "advertising",
  "recommendations",
  "measurement",
  "research",
  "security",
  "clean_room",
  "ai_assist",
  "ai_improvement",
];
/** Short spellings of the AI purposes (MK-91). */
const ALIAS: Record<string, string> = { ai: "ai_assist", ai_training: "ai_improvement" };
const REGION = /^[A-Z]{2,3}(-[A-Z0-9]{1,3})?$/;

const text = (v: unknown) => (v === undefined || v === null || v === "" ? null : String(v).trim());
/** "PURPOSE_ANALYTICS" and "analytics" are one purpose; the API stores the short name. */
const purposeOf = (v: unknown) => {
  const p = text(v)
    ?.toLowerCase()
    .replace(/^purpose_/, "");
  return p === undefined ? null : (ALIAS[p] ?? p);
};
const regionOf = (v: unknown) => text(v)?.toUpperCase() ?? null;

/** A policy is identified by its scope: event, purpose, property and visitor region ("*" = any). */
const scopeOf = (i: Record<string, unknown>) => [
  text(i.eventName) ?? "*",
  purposeOf(i.purpose) ?? "*",
  text(i.propertyId ?? i.property) ?? "*",
  regionOf(i.region) ?? "*",
];
const label = (i: Record<string, unknown>) => scopeOf(i).join("/");

const policyOf = (ctx: Ctx, d: Item) => ({
  eventName: text(d.eventName),
  purpose: purposeOf(d.purpose),
  propertyId: d.propertyId || d.property ? pid(ctx, d) : null,
  region: regionOf(d.region),
  days: d.days,
});
const put = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("PUT", "retention", { orgId: ctx.org, policy: policyOf(ctx, d) }));

interface Listed {
  policies?: Record<string, unknown>[];
  maxDays?: number;
}
/** GET /retention once per plan: the policies and, on servers that enforce it, the ceiling. */
const listed = new WeakMap<Ctx, Promise<Listed>>();
const read = (ctx: Ctx): Promise<Listed> => {
  let p = listed.get(ctx);
  if (!p) {
    p = ctx.call("GET", "retention").then((j) => (j ?? {}) as Listed);
    listed.set(ctx, p);
  }
  return p;
};

// CON-8, CS-54: event retention policies. The shortest matching policy wins; a policy can only
// shorten the event window, so the API refuses days above its `maxDays` and so does the plan.
export const kind = {
  key: (i) => label(i),
  label,
  compare: ["days"],
  check(raw) {
    const days = raw.days;
    if (!(typeof days === "number" && Number.isInteger(days) && days >= 1))
      throw new Error(`retention "${label(raw)}": days must be a whole number, 1 or more`);
    const purpose = purposeOf(raw.purpose);
    if (purpose && !PURPOSES.includes(purpose))
      throw new Error(`retention "${label(raw)}": purpose must be one of ${PURPOSES.join(", ")}`);
    const region = regionOf(raw.region);
    if (region && !REGION.test(region))
      throw new Error(
        `retention "${label(raw)}": region must be a group (EU, EEA, UK), a country (DE) or a subdivision (CA-QC)`,
      );
    if (scopeOf(raw).every((s) => s === "*"))
      throw new Error("retention: set eventName, purpose, property or region");
  },
  async list(ctx, desired) {
    const { policies = [], maxDays } = await read(ctx);
    // The API's own refusal (422 days_exceeds_event_ceiling), at plan time.
    for (const d of desired)
      if (maxDays && Number(d.days) > maxDays)
        throw new Error(
          `retention "${d.name}": days_exceeds_event_ceiling: days ${String(d.days)} is above the ` +
            `maximum ${maxDays}; raw events are kept at most ${maxDays} days and a policy can only shorten that`,
        );
    return policies.map((p) => ({ ...p, name: label(p) }));
  },
  create: put,
  update: put,
  remove: async (ctx, l) => void (await ctx.call("DELETE", `retention?id=${enc(String(l.id))}`)),
  /** How many stored events the policy would delete on the next run (PUT /retention?dryRun=1). */
  async note(ctx, d) {
    // Only servers that answer `maxDays` know dryRun; an older one would store the policy.
    if (!(await read(ctx)).maxDays) return null;
    const r = (await ctx.call("PUT", "retention?dryRun=1", {
      orgId: ctx.org,
      policy: policyOf(ctx, d),
    })) as { dryRun?: boolean; wouldDelete?: { events?: number }; alreadyOverdue?: number } | null;
    if (r?.dryRun !== true) return null;
    const also = r.alreadyOverdue ? ` (${r.alreadyOverdue} more already due)` : "";
    return `would delete ${r.wouldDelete?.events ?? 0} stored event(s) on the next run${also}`;
  },
} satisfies Adapter;

/** JSON Schema of the `retention` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Event retention policies (CON-8, CS-54): PUT /retention per item. An event is deleted once older than the shortest policy that matches it; a policy can only shorten the event window (GET /retention `maxDays`, 395 by default), so more days are refused at plan time. An item is identified by its scope (eventName, purpose, property, region); `days` is the only field compared.",
  items: {
    type: "object",
    required: ["days"],
    anyOf: [
      {
        required: ["eventName"],
      },
      {
        required: ["purpose"],
      },
      {
        required: ["property"],
      },
      {
        required: ["propertyId"],
      },
      {
        required: ["region"],
      },
    ],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        description: "Display name in the plan; defaults to the scope.",
      },
      eventName: {
        type: "string",
        minLength: 1,
        maxLength: 200,
      },
      purpose: {
        type: "string",
        description: `One of ${PURPOSES.join(", ")} (or its PURPOSE_ form).`,
      },
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
        format: "uuid",
      },
      region: {
        type: "string",
        description:
          "Where the visitor was (the location stamped on the event): a group (EU, EEA, UK), a country (DE) or a subdivision (CA-QC). Not the storage cell.",
      },
      days: {
        type: "integer",
        minimum: 1,
      },
    },
  },
};
