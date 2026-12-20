import { type Adapter, consentRegions, perProperty, pid, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 220;

// CON-2 / CON-8 / CON-12: jurisdiction defaults, retention, GPC per property; CS-30 / CS-37: what a
// full CMP withdrawal does and what a revoke does to stored events.
const base = perProperty("consent/settings", "consent settings API (CON-2, CON-12)", {
  // GET also returns the org-wide rows (propertyId null); a property item manages only its own.
  // A property with no regions and both options at their defaults has nothing managed: no item.
  read: (doc, p) => {
    const regions = consentRegions(rowsOf(doc.regions ?? []).filter((r) => r.propertyId === p));
    const cmpWithdrawal = doc.cmpWithdrawal ?? "revoke";
    const onRevoke = doc.onRevoke ?? "keep";
    if (regions.length === 0 && cmpWithdrawal === "revoke" && onRevoke === "keep") return null;
    return { regions, cmpWithdrawal, onRevoke };
  },
  // A key the item leaves out is not sent, so the live value stays (regions are replaced as a set).
  body: (d, p) => ({
    propertyId: p,
    ...(d.regions !== undefined ? { regions: d.regions } : {}),
    ...(d.cmpWithdrawal !== undefined ? { cmpWithdrawal: d.cmpWithdrawal } : {}),
    ...(d.onRevoke !== undefined ? { onRevoke: d.onRevoke } : {}),
  }),
  putPath: "consent/settings",
  view: (d) => ({ ...d, regions: consentRegions(d.regions) }),
});

interface Impact {
  dryRun?: boolean;
  coverageDays?: number;
  windowDays?: number;
  totalEvents?: number;
  changedEvents?: number;
  share?: number | null;
  byCountry?: { country: string; subdivision: string; changedEvents: number; share: number }[];
}

export const kind = {
  ...base,
  /**
   * CS-9: what the change would do to real traffic, from PUT /consent/settings?dryRun=1: the
   * events of the last 7 days that would be handled differently, by country. Writes nothing.
   */
  async note(ctx, d) {
    if (d.regions === undefined) return null;
    const r = (await ctx.call("PUT", `consent/settings?dryRun=1`, {
      orgId: ctx.org,
      propertyId: pid(ctx, d),
      regions: d.regions,
    })) as Impact | null;
    // an older server stores the change instead of answering a dry run: say nothing
    if (r?.dryRun !== true || r.windowDays === undefined) return null;
    if (!r.coverageDays)
      return `no impact estimate: no events were counted in the last ${r.windowDays} days`;
    const top = (r.byCountry ?? [])
      .filter((c) => c.changedEvents > 0)
      .slice(0, 3)
      .map((c) => `${c.country}${c.subdivision ? `-${c.subdivision}` : ""} ${Math.round(c.share * 100)}%`);
    const pct = Math.round((r.share ?? 0) * 1000) / 10;
    return (
      `would change how ${r.changedEvents ?? 0} of ${r.totalEvents ?? 0} events (${pct}%) of the last ` +
      `${r.coverageDays} day(s) are handled${top.length ? `: ${top.join(", ")}` : ""}`
    );
  },
} satisfies Adapter;

/** JSON Schema of the `consent` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Consent settings of one property (CON-2, CON-12, CS-30, CS-37): PUT /consent/settings replaces its region set and sets its two consent options; a key you leave out keeps its live value. Org-wide rows and retention are not managed here. Sensitive (CFG-8).",
  items: {
    type: "object",
    anyOf: [
      {
        required: ["property"],
      },
      {
        required: ["propertyId"],
      },
    ],
    additionalProperties: false,
    properties: {
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
        format: "uuid",
      },
      cmpWithdrawal: {
        enum: ["revoke", "erase"],
        default: "revoke",
        description:
          "What a full withdrawal relayed by the consent platform does on this property: revoke consent and what was derived from it, or also erase the person and delete the raw events. A change that denies only some purposes never erases.",
      },
      onRevoke: {
        enum: ["keep", "strip_purpose", "delete_if_no_purpose_left"],
        default: "keep",
        description:
          "What a revoke that does not erase does to the raw events already stored: keep them until retention, remove the revoked purposes from each, or also delete (permanently) the events left with no purpose.",
      },
      regions: {
        type: "array",
        maxItems: 300,
        items: {
          type: "object",
          required: ["region", "mode"],
          additionalProperties: false,
          properties: {
            region: {
              type: "string",
              description: "'*', a group (EU, EEA, UK), a country (DE) or a subdivision (CA-QC).",
            },
            mode: {
              enum: ["opt_in", "opt_out"],
            },
            defaultPurposes: {
              type: "array",
              maxItems: 8,
              items: {
                $ref: "#/$defs/purpose",
              },
            },
            honorGpc: {
              type: "boolean",
              default: true,
            },
            honorDnt: {
              type: "boolean",
              default: false,
            },
            gpcRemoves: {
              type: "array",
              maxItems: 7,
              items: {
                $ref: "#/$defs/purpose",
              },
              description:
                "Purposes a GPC signal removes where honorGpc is on. Left out: advertising, clean_room, research. security is refused. A row for the US, a US subdivision or a group with US subdivisions must keep the three (the API answers 422 gpc_removes_below_required).",
            },
            dntRemoves: {
              type: "array",
              maxItems: 7,
              items: {
                $ref: "#/$defs/purpose",
              },
              description:
                "Purposes a DNT signal removes where honorDnt is on. Left out: advertising, clean_room, research. security is refused.",
            },
            verifyConsentRef: {
              type: "boolean",
              default: false,
            },
          },
        },
      },
    },
  },
};
