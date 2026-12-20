import type { Adapter, Ctx, Item } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 91;

/** The cap in the form the API answers: `{max, perSecs}`; `per_secs` is the deprecated spelling. */
const cap = (v: unknown): { max: unknown; perSecs: unknown } | null => {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  return { max: c.max, perSecs: c.perSecs ?? c.per_secs };
};

const put = async (ctx: Ctx, d: Item) => {
  // the body always carries the cap (`null` removes it): a file that names only journeyEvents keeps it
  const live =
    d.frequencyCap === undefined
      ? (((await ctx.call("GET", "journeys/settings")) ?? {}) as Record<string, unknown>)
          .frequencyCap
      : undefined;
  await ctx.call("PUT", "journeys/settings", {
    orgId: ctx.org,
    frequencyCap: cap(d.frequencyCap === undefined ? live : d.frequencyCap),
    ...(d.journeyEvents === undefined ? {} : { journeyEvents: d.journeyEvents }),
  });
};

// JRN-3, MK-70: the org-wide journey settings, one document: the frequency cap per person across
// every journey, and the switch for event-entry journeys.
export const kind = {
  singleton: true,
  key: () => "default",
  label: () => "default",
  compare: ["frequencyCap", "journeyEvents"],
  async list(ctx) {
    const r = ((await ctx.call("GET", "journeys/settings")) ?? {}) as Record<string, unknown>;
    return [{ name: "default", frequencyCap: cap(r.frequencyCap), journeyEvents: r.journeyEvents }];
  },
  view: (d) => (d.frequencyCap === undefined ? d : { ...d, frequencyCap: cap(d.frequencyCap) }),
  create: put,
  update: put,
} satisfies Adapter;

/** JSON Schema of the `journeySettings` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  additionalProperties: false,
  description:
    "Org-wide journey settings (one document; a map). `frequencyCap` is the most messages one person gets across every journey in a window (null removes the cap); `journeyEvents: false` stops event-entry journeys, wait_event releases and exit_on for the org.",
  properties: {
    frequencyCap: {
      type: ["object", "null"],
      required: ["max", "perSecs"],
      additionalProperties: false,
      properties: {
        max: { type: "integer", minimum: 1 },
        perSecs: { type: "integer", minimum: 1 },
      },
    },
    journeyEvents: { type: "boolean" },
  },
};
