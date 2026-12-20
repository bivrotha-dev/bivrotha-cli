import type { Adapter, Ctx } from "./_lib.ts";

/** Position in the apply order; a new kind picks a free number. */
export const order = 359;

type Dim = { event: string; path: string };

const PATH = /^[A-Za-z0-9_][A-Za-z0-9_-]*(\.[A-Za-z0-9_][A-Za-z0-9_-]*){0,3}$/;

/** A list as the API keeps it: `*` when no event is named, in a fixed order, so a file's order does not matter. */
const normal = (list: Partial<Dim>[]): Dim[] =>
  list
    .map((d) => ({ event: d.event ?? "*", path: String(d.path) }))
    .sort((a, b) => `${a.event}\u0000${a.path}`.localeCompare(`${b.event}\u0000${b.path}`));

async function put(ctx: Ctx, d: Record<string, unknown>) {
  await ctx.call("PUT", `analytics/dimensions${ctx.org ? `?orgId=${ctx.org}` : ""}`, {
    dimensions: normal((d.dimensions as Dim[] | undefined) ?? []),
  });
}

// AJ-92: the attribute paths kept on every stored event. One per org: GET/PUT /analytics/dimensions.
// The list replaces the whole set, so a path a file leaves out stops being kept.
export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: ["dimensions"],
  check(raw) {
    const list = raw.dimensions;
    if (!Array.isArray(list) || list.length > 200)
      throw new Error("analyticsDimensions: dimensions must be a list of at most 200 entries");
    const seen = new Set<string>();
    const per = new Map<string, number>();
    for (const [i, x] of list.entries()) {
      const where = `analyticsDimensions: dimensions[${i}]`;
      if (!x || typeof x !== "object") throw new Error(`${where} must be {event?, path}`);
      for (const k of Object.keys(x))
        if (k !== "event" && k !== "path") throw new Error(`${where}: unknown field ${k}`);
      const { event = "*", path } = x as Partial<Dim>;
      if (typeof event !== "string" || !event || event.length > 120)
        throw new Error(`${where}.event must be an event name or *`);
      if (typeof path !== "string" || path.length > 64 || !PATH.test(path))
        throw new Error(
          `${where}.path must be 1 to 4 keys joined by a dot (no array indexes), at most 64 characters`,
        );
      const key = `${event}\u0000${path}`;
      if (seen.has(key)) throw new Error(`${where} repeats ${event} ${path}`);
      seen.add(key);
      per.set(event, (per.get(event) ?? 0) + 1);
      if ((per.get(event) ?? 0) > 64)
        throw new Error(`analyticsDimensions: at most 64 paths per event name (${event})`);
    }
  },
  async list(ctx) {
    const j = (await ctx.call("GET", "analytics/dimensions")) as { dimensions?: Dim[] } | null;
    return j ? [{ name: "default", dimensions: normal(j.dimensions ?? []) }] : [];
  },
  create: (ctx, d) => put(ctx, d),
  update: (ctx, d) => put(ctx, d),
  view: (d) => ({ ...d, dimensions: normal((d.dimensions as Dim[] | undefined) ?? []) }),
} satisfies Adapter;

/** JSON Schema of the `analyticsDimensions` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "The attribute paths kept on every stored event as analytics dimensions (AJ-92), one per org: PUT /analytics/dimensions replaces the whole set, so a path left out stops being kept on new events. Values already stored stay; backfill is a separate call (`bivrotha analytics dimensions backfill`).",
  required: ["dimensions"],
  properties: {
    dimensions: {
      type: "array",
      maxItems: 200,
      items: {
        type: "object",
        required: ["path"],
        additionalProperties: false,
        properties: {
          event: {
            type: "string",
            minLength: 1,
            maxLength: 120,
            description: "An event name; default * (every event).",
          },
          path: {
            type: "string",
            maxLength: 64,
            pattern: "^[A-Za-z0-9_][A-Za-z0-9_-]*(\\.[A-Za-z0-9_][A-Za-z0-9_-]*){0,3}$",
            description: "1 to 4 keys joined by a dot, e.g. item.category; read as attr.<path>.",
          },
        },
      },
    },
  },
  additionalProperties: false,
} as const;
