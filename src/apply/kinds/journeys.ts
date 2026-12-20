import { type Adapter, byName, type Ctx, enc, type Item, rowsOf, stable } from "./_lib.ts";

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Shallow camelCase; an explicit snake_case key wins over its camelCase twin, as on the server. */
function camelShallow(v: unknown): unknown {
  if (!isObj(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (camel(k) === k) out[k] = x;
  for (const [k, x] of Object.entries(v)) if (camel(k) !== k) out[camel(k)] = x;
  return out;
}

/**
 * AJ-32: a journey definition in the canonical camelCase spelling, so a file written in either
 * spelling compares equal to what `GET /journeys?case=camel` returns. Mirrors `journeyDefOutCase`
 * in the app: step names, `feature` condition values and `where` values are never renamed.
 */
export function camelDefinition(def: unknown): unknown {
  const d = camelShallow(def);
  if (!isObj(d)) return d;
  // AJ-52: a frequency cap is one entry or a list of entries
  for (const k of ["entry", "quietHours", "frequencyCap", "throttle", "goal"])
    if (k in d) d[k] = Array.isArray(d[k]) ? d[k].map(camelShallow) : camelShallow(d[k]);
  // AJ-35: exitOn entries may be {event, keyPath, anyKey}; AJ-36: the earlier spelling of the flag
  if (Array.isArray(d.exitOn)) d.exitOn = d.exitOn.map(camelShallow);
  if ("exitOnAudienceExit" in d && !("exitWhenNotMember" in d)) {
    d.exitWhenNotMember = d.exitOnAudienceExit;
    delete d.exitOnAudienceExit;
  }
  if (isObj(d.steps))
    d.steps = Object.fromEntries(
      Object.entries(d.steps).map(([name, step]) => {
        const s = camelShallow(step);
        if (isObj(s) && "cond" in s) s.cond = camelShallow(s.cond);
        if (isObj(s) && "to" in s) s.to = camelShallow(s.to);
        // RC-92, RC-110: a send's recommend block and sendAt object (a string stays as it is)
        for (const key of ["recommend", "sendAt"])
          if (isObj(s) && key in s) s[key] = camelShallow(s[key]);
        return [name, s];
      }),
    );
  return d;
}

/** AJ-33: a definition goes to /publish, a status to /status: one write path each. */
async function journeyWrite(ctx: Ctx, id: string, d: Item, l?: Item) {
  const same = (a: unknown, b: unknown) =>
    stable(camelDefinition(a)) === stable(camelDefinition(b));
  if (d.definition !== undefined && !same(d.definition, l?.definition))
    await ctx.call("POST", `journeys/${enc(id)}/publish`, {
      orgId: ctx.org,
      definition: d.definition,
    });
  if (d.status !== undefined && d.status !== l?.status)
    // AJ-37: how to go live is a request, not state: only the call that changes the status carries it
    await ctx.call("POST", `journeys/${enc(id)}/status`, {
      orgId: ctx.org,
      status: d.status,
      ...(d.enrolExisting === true ? { enrolExisting: true } : {}),
      ...(typeof d.onResume === "string" ? { onResume: d.onResume } : {}),
    });
}

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 90;

export const kind = {
  key: byName,
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "journeys?case=camel")).map((r) => ({
      id: r.id,
      name: String(r.name),
      status: r.status,
      definition: r.definition,
    }));
  },
  async create(ctx, d) {
    const r = (await ctx.call("POST", "journeys", { orgId: ctx.org, name: d.name })) as {
      id?: string;
    } | null;
    if (r?.id) await journeyWrite(ctx, r.id, d);
  },
  update: (ctx, d, l) => journeyWrite(ctx, String(l.id), d, l),
  // The file may spell the definition either way; live is requested in camelCase.
  view: (d) => {
    const { enrolExisting: _e, onResume: _r, ...rest } = d; // go-live requests are never drift
    return rest.definition === undefined
      ? rest
      : { ...rest, definition: camelDefinition(rest.definition) };
  },
  // No delete route: prune pauses instead of removing history.
  remove: async (ctx, l) =>
    void (await ctx.call("POST", `journeys/${enc(String(l.id))}/status`, {
      orgId: ctx.org,
      status: "paused",
    })),
} satisfies Adapter;

/** JSON Schema of the `journeys` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name"],
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      status: {
        enum: ["draft", "live", "paused"],
      },
      definition: {
        $ref: "#/$defs/json",
        description:
          "A changed definition publishes the next immutable version. `property_ids` (or `propertyIds`) inside it, at most 20 property ids, limits the events the journey reacts to; left out, a journey entered from an audience inherits the audience's scope.",
        properties: {
          property_ids: { type: "array", items: { type: "string", format: "uuid" }, maxItems: 20 },
          propertyIds: { type: "array", items: { type: "string", format: "uuid" }, maxItems: 20 },
        },
      },
      enrolExisting: {
        type: "boolean",
        description:
          "Only when the file sets status live: an audience entry that enrols on enter also enrols the members already in. Used for the change to live; never compared.",
      },
      onResume: {
        enum: ["continue", "skip_missed", "shift"],
        description:
          "Only when a paused journey goes live: what its overdue enrolments do. Used for the change to live; never compared.",
      },
    },
  },
};
