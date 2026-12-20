import type { Adapter, Ctx } from "./_lib.ts";

/** Position in the apply order (after the touch types, which it sits beside). A new kind picks a free number. */
export const order = 217;

// AJ-98: the org's channel rules and referral-code parameters. One per org: GET/PUT
// /analytics/attribution/settings. A part a file leaves out has its default (no rules, the four
// default parameters), so it is sent as that default and a partial file is still in sync.
const DEFAULTS = {
  channelRules: [],
  codeParams: ["ref", "referral_code", "partner", "via"],
} as const;
const FIELDS = Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[];
const WHEN = ["source", "medium", "referrerHost", "code"];

const obj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const names = (v: unknown) =>
  Array.isArray(v) && v.length >= 1 && v.length <= 50 && v.every((x) => typeof x === "string" && x);

function checkRules(v: unknown): void {
  if (!Array.isArray(v) || v.length > 50)
    throw new Error("attributionSettings: channelRules must be a list of at most 50 rules");
  for (const [i, r] of v.entries()) {
    const at = `attributionSettings: channelRules[${i}]`;
    if (
      !obj(r) ||
      typeof r.channel !== "string" ||
      !r.channel ||
      r.channel.length > 64 ||
      !obj(r.when)
    )
      throw new Error(`${at} must be {channel, when}`);
    for (const k of Object.keys(r))
      if (k !== "channel" && k !== "when") throw new Error(`${at}: unknown field ${k}`);
    const when = r.when;
    if (!Object.keys(when).length) throw new Error(`${at}.when needs one of ${WHEN.join(", ")}`);
    for (const [k, x] of Object.entries(when)) {
      if (!WHEN.includes(k)) throw new Error(`${at}.when: unknown field ${k}`);
      if (!(k === "code" && x === "any") && !names(x))
        throw new Error(
          `${at}.when.${k} must be a list of 1 to 50 values${k === "code" ? ' or "any"' : ""}`,
        );
    }
  }
}

const pick = (o: Record<string, unknown>) =>
  Object.fromEntries(FIELDS.filter((f) => o[f] !== undefined).map((f) => [f, o[f]]));

const put = (ctx: Ctx, d: Record<string, unknown>) =>
  ctx.call("PUT", `analytics/attribution/settings${ctx.org ? `?orgId=${ctx.org}` : ""}`, {
    ...DEFAULTS,
    ...pick(d),
  });

export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: FIELDS,
  check(raw) {
    if (raw.channelRules !== undefined) checkRules(raw.channelRules);
    if (
      raw.codeParams !== undefined &&
      !(
        Array.isArray(raw.codeParams) &&
        raw.codeParams.length >= 1 &&
        raw.codeParams.length <= 10 &&
        raw.codeParams.every((p) => typeof p === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(p))
      )
    )
      throw new Error(
        "attributionSettings: codeParams must be 1 to 10 names of letters, digits, _ . or -",
      );
  },
  async list(ctx) {
    const j = (await ctx.call("GET", "analytics/attribution/settings")) as Record<
      string,
      unknown
    > | null;
    return j ? [{ name: "default", ...DEFAULTS, ...pick(j) }] : [];
  },
  create: async (ctx, d) => void (await put(ctx, d)),
  update: async (ctx, d) => void (await put(ctx, d)),
  view: (d) => ({ ...d, ...DEFAULTS, ...pick(d) }),
} satisfies Adapter;

/** JSON Schema of the `attributionSettings` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "How touches are grouped into channels and where a referral code is read from (AJ-98), one per org: PUT /analytics/attribution/settings. A part left out has its default.",
  properties: {
    channelRules: {
      type: "array",
      maxItems: 50,
      description:
        "Ordered, first match wins: a marketing touch that meets every condition of `when` reports under `channel`. Applies to past touches too.",
      items: {
        type: "object",
        required: ["channel", "when"],
        additionalProperties: false,
        properties: {
          channel: { type: "string", minLength: 1, maxLength: 64 },
          when: {
            type: "object",
            minProperties: 1,
            additionalProperties: false,
            properties: {
              source: { type: "array", minItems: 1, maxItems: 50, items: { type: "string" } },
              medium: { type: "array", minItems: 1, maxItems: 50, items: { type: "string" } },
              referrerHost: {
                type: "array",
                minItems: 1,
                maxItems: 50,
                items: { type: "string" },
                description: "Host suffix: example.com also matches www.example.com.",
              },
              code: {
                anyOf: [
                  { const: "any" },
                  { type: "array", minItems: 1, maxItems: 50, items: { type: "string" } },
                ],
                description: '"any" (the touch carries a referral code) or the codes that count.',
              },
            },
          },
        },
      },
    },
    codeParams: {
      type: "array",
      minItems: 1,
      maxItems: 10,
      items: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,40}$" },
      description:
        "URL parameters and event attributes a referral code is read from, in order (default ref, referral_code, partner, via).",
    },
  },
  additionalProperties: false,
} as const;
