import {
  type Adapter,
  enc,
  flagGuardrailError,
  flagWrite,
  type Item,
  propIds,
  rowsOf,
  scoped,
  without,
} from "./_lib.ts";
import { guardrailProperties } from "./_metric.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 70;

export const kind = {
  key: scoped,
  property: true,
  // docs/flags.md writes a flag as propertyId + key; the key is then its name.
  check(r) {
    const g = flagGuardrailError(r);
    if (g) throw new Error(`flags: ${g}`);
    if (r.purpose !== undefined && r.purpose !== "personalization" && r.purpose !== "necessary")
      throw new Error('flags: purpose must be "personalization" or "necessary"');
    if (r.purpose === "necessary") {
      // the API answers the same with 422 invalid_flag; catch it before the plan
      const bad = (Array.isArray(r.rules) ? (r.rules as Item[]) : [])
        .flatMap((x) => (Array.isArray(x.conditions) ? (x.conditions as Item[]) : []))
        .some((c) => /^(audience$|trait\.predicted\.|preference\.)/.test(String(c.attr)));
      if (bad || r.audience)
        throw new Error("flags: a necessary flag cannot target by audience or prediction score");
    }
    if (r.key === undefined) return;
    if (!(r.propertyId ?? r.property)) throw new Error("flags: an item needs propertyId and key");
    if (r.name !== undefined && r.name !== r.key)
      throw new Error(`flags: name must be the key "${String(r.key)}"`);
  },
  label: (r) => String(r.key),
  // live lists the key as the name and schedule times as ISO instants (toISOString)
  view(d) {
    const v: Item = { ...without(d, "key"), name: d.name };
    for (const t of ["start_at", "end_at"] as const) {
      const ms = typeof d[t] === "string" ? Date.parse(d[t] as string) : Number.NaN;
      if (!Number.isNaN(ms)) v[t] = new Date(ms).toISOString();
    }
    return v;
  },
  async list(ctx, desired) {
    const out: Item[] = [];
    for (const p of propIds(ctx, desired))
      for (const r of rowsOf(await ctx.call("GET", `flags?propertyId=${enc(p)}`)))
        out.push({ ...without(r as Item, "key"), name: String(r.key), propertyId: p });
    return out;
  },
  create: flagWrite,
  update: flagWrite,
  async remove(ctx, l) {
    const h = ctx.confirmEnv ? { "x-confirm-environment": ctx.confirmEnv } : undefined;
    await ctx.call(
      "DELETE",
      `flags/${enc(l.name)}?propertyId=${enc(String(l.propertyId))}`,
      undefined,
      h,
    );
  },
} satisfies Adapter;

/** JSON Schema of the `flags` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name", "enabled", "default_variant"],
    anyOf: [
      {
        required: ["property"],
      },
      {
        required: ["propertyId"],
      },
    ],
    properties: {
      name: {
        type: "string",
        pattern: "^[a-z][a-z0-9_.-]{0,63}$",
        description: "The flag key.",
      },
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
      },
      enabled: {
        type: "boolean",
      },
      default_variant: {
        type: "string",
        minLength: 1,
      },
      variants: {
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          required: ["key", "weight"],
          properties: {
            key: {
              type: "string",
            },
            weight: {
              type: "integer",
              minimum: 0,
            },
          },
        },
      },
      audience: {
        type: ["string", "null"],
      },
      rollout_pct: {
        type: "number",
        minimum: 0,
        maximum: 100,
      },
      purpose: {
        enum: ["personalization", "necessary"],
        default: "personalization",
        description:
          "AJ-67: `necessary` marks an operational flag (kill switch, staged rollout): evaluated without personalization consent, and it cannot target by audience, prediction score or preference.",
      },
      bucket_by: {
        type: "string",
        pattern: "^(subject|first_seen_id|group:[a-z][a-z0-9_]{0,31})$",
        default: "subject",
        description:
          "AJ-68: what the bucket is hashed on: `subject`, `first_seen_id` (the variant survives signup) or `group:<kind>`.",
      },
      prerequisites: {
        type: "array",
        maxItems: 5,
        description:
          "AJ-74: flags of the property that must serve the listed variant to the same subject first; otherwise this flag serves its default with no exposure. No cycles, a chain at most 5 deep.",
        items: {
          type: "object",
          required: ["flag", "variant"],
          additionalProperties: false,
          properties: {
            flag: {
              type: "string",
              pattern: "^[a-z][a-z0-9_.-]{0,63}$",
            },
            variant: {
              type: "string",
              minLength: 1,
            },
          },
        },
      },
      exclusion_group: {
        type: ["string", "null"],
        pattern: "^[a-z][a-z0-9_.-]{0,63}$",
        description:
          "AJ-74: flags of one exclusion group split the population, so nobody is assigned by two of them. Needs exclusion_share.",
      },
      exclusion_share: {
        type: ["number", "null"],
        exclusiveMinimum: 0,
        maximum: 100,
        description:
          "AJ-74: percent of the exclusion group this flag owns; the server allocates the range and keeps it until the share changes.",
      },
      guardrails: {
        type: "array",
        maxItems: 10,
        description:
          "FLG-7: rollout guardrails for a flag with no running experiment. A breach kills the flag.",
        items: {
          type: "object",
          additionalProperties: false,
          anyOf: [{ required: ["event"] }, { required: ["metric"] }],
          properties: guardrailProperties,
          description:
            "AJ-81: a metric (`metric`, default the conversion of `event`) that must not fall (direction drop, max_drop_pct) or grow (direction rise, max_change_pct) by more than the limit; min_exposed people per arm (default 200).",
        },
      },
      rollout_plan: {
        type: ["array", "null"],
        maxItems: 10,
        description:
          "AJ-75: a staged rollout. Steps of `pct` (strictly rising) and `hold_secs`; an enabled flag serves the first step and moves to the next when the hold has passed and no guardrail is breached. The last step needs no hold.",
        items: {
          type: "object",
          required: ["pct"],
          additionalProperties: false,
          properties: {
            pct: { type: "number", exclusiveMinimum: 0, maximum: 100 },
            hold_secs: { type: "integer", minimum: 60, maximum: 2592000 },
          },
        },
      },
      guardrail_baseline_days: {
        type: "integer",
        minimum: 1,
        maximum: 28,
        default: 7,
        description: "FLG-7: days before the rollout that form the guardrail baseline.",
      },
    },
  },
};
