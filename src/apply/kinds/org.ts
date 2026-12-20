import { type Adapter, enc, type Item } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 15;

const CATEGORIES = ["technical", "billing", "security", "privacy"] as const;

/** The four categories, each a sorted list of lower-case addresses without repeats (the API's own form). */
const normalise = (c: unknown): Record<string, string[]> => {
  const o = (c ?? {}) as Record<string, unknown>;
  const list = (k: string) =>
    ((o[k] as string[] | undefined) ?? []).map((e) => e.trim().toLowerCase());
  return Object.fromEntries(CATEGORIES.map((k) => [k, [...new Set(list(k))].sort()]));
};

const orgPath = (ctx: { org?: string | undefined }) => {
  if (!ctx.org) throw new Error("the org kind needs an org: pass --org or set BIVROTHA_ORG");
  return `orgs/${enc(ctx.org)}`;
};

/** EV-52: a key left out is no reporting currency (null clears it). */
const reporting = (d: Item) =>
  typeof d.reportingCurrency === "string" ? d.reportingCurrency.toUpperCase() : null;
const patch = (d: Item) => ({ contacts: normalise(d.contacts), reportingCurrency: reporting(d) });

// F-P37: the org's notice contacts (who is emailed about deprecations, quota, security and privacy). One per org.
// A category left out is declared empty and falls back to the org owners.
export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: ["contacts", "reportingCurrency"],
  async list(ctx) {
    const j = (await ctx.call("GET", orgPath(ctx))) as {
      contacts?: unknown;
      reportingCurrency?: string | null;
    } | null;
    return j
      ? [
          {
            name: "default",
            contacts: normalise(j.contacts),
            reportingCurrency: j.reportingCurrency ?? null,
          } as Item,
        ]
      : [];
  },
  create: async (ctx, d) => void (await ctx.call("PATCH", orgPath(ctx), patch(d))),
  update: async (ctx, d) => void (await ctx.call("PATCH", orgPath(ctx), patch(d))),
  view: (d) => ({ ...d, contacts: normalise(d.contacts), reportingCurrency: reporting(d) }),
} satisfies Adapter;

const emails = {
  type: "array",
  items: { type: "string", format: "email" },
  maxItems: 10,
  uniqueItems: true,
};

/** JSON Schema of the `org` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "The org's settings kept as code: its notice contacts and reporting currency. A category left out is declared empty, so its notices go to the org owners.",
  properties: {
    reportingCurrency: {
      type: ["string", "null"],
      pattern: "^[A-Za-z]{3}$",
      description:
        "EV-52: the ISO 4217 currency events are also stored and reported in (400 unknown_currency when it has no daily rate). Left out clears it.",
    },
    contacts: {
      type: "object",
      description:
        "Who Bivrotha emails: technical (deprecations, incidents, key expiry), billing (quota and invoices), security (incidents and breaches), privacy (breaches, sub-processors, DPA updates). Up to 10 addresses each.",
      properties: {
        technical: emails,
        billing: emails,
        security: emails,
        privacy: emails,
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};
