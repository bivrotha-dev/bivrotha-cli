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

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 70;

export const kind = {
  key: scoped,
  property: true,
  // docs/flags.md writes a flag as propertyId + key; the key is then its name.
  check(r) {
    const g = flagGuardrailError(r);
    if (g) throw new Error(`flags: ${g}`);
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
      `flags?propertyId=${enc(String(l.propertyId))}&key=${enc(l.name)}`,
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
      guardrails: {
        type: "array",
        maxItems: 10,
        description:
          "FLG-7: rollout guardrails for a flag with no running experiment. A breach kills the flag.",
        items: {
          type: "object",
          required: ["event", "max_drop_pct"],
          additionalProperties: false,
          properties: {
            event: {
              type: "string",
              minLength: 1,
            },
            max_drop_pct: {
              type: "number",
              exclusiveMinimum: 0,
              maximum: 100,
            },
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
