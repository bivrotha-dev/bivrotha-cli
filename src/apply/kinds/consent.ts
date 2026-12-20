import {
  type Adapter,
  type Ctx,
  consentNotices,
  consentRegions,
  type Item,
  perProperty,
  pid,
  rowsOf,
} from "./_lib.ts";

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
    // the notice list of this property only (CS-18); an older server answers none
    const notices = consentNotices(doc.notices ?? []);
    if (
      regions.length === 0 &&
      notices.length === 0 &&
      cmpWithdrawal === "revoke" &&
      onRevoke === "keep"
    )
      return null;
    return { regions, notices, cmpWithdrawal, onRevoke };
  },
  // A key the item leaves out is not sent, so the live value stays (regions are replaced as a set).
  body: (d, p) => ({
    propertyId: p,
    ...(d.regions !== undefined ? { regions: d.regions } : {}),
    ...(d.notices !== undefined ? { notices: consentNotices(d.notices) } : {}),
    ...(d.cmpWithdrawal !== undefined ? { cmpWithdrawal: d.cmpWithdrawal } : {}),
    ...(d.onRevoke !== undefined ? { onRevoke: d.onRevoke } : {}),
    // CS-4: guard rails the author accepts (e.g. "gpc_below_required"); sent with every write, never read back
    ...(d.acknowledge !== undefined ? { acknowledge: d.acknowledge } : {}),
  }),
  putPath: "consent/settings",
  // `acknowledge` is write-only: leaving it out of the compared view keeps a plan from showing it as drift
  view: ({ acknowledge: _acknowledge, ...d }) => ({
    ...d,
    regions: consentRegions(d.regions),
    ...(d.notices !== undefined ? { notices: consentNotices(d.notices) } : {}),
  }),
});

interface NoticeImpact {
  impact?: { version: string; subjects: number; shareOfConsented: number; invalidatesAt: string }[];
}

interface Impact {
  dryRun?: boolean;
  coverageDays?: number;
  windowDays?: number;
  totalEvents?: number;
  changedEvents?: number;
  share?: number | null;
  byCountry?: { country: string; subdivision: string; changedEvents: number; share: number }[];
}

/** CS-18: how many people each material notice version asks again, from POST /consent/notices/impact. */
async function noticeNote(ctx: Ctx, d: Item) {
  const r = (await ctx.call("POST", "consent/notices/impact", {
    orgId: ctx.org,
    propertyId: pid(ctx, d),
    notices: consentNotices(d.notices),
  })) as NoticeImpact | null;
  const hit = (r?.impact ?? []).filter((i) => i.subjects > 0);
  if (!hit.length) return null;
  return hit
    .map(
      (i) =>
        `notice ${i.version} makes ${i.subjects} people's consent stale on ${i.invalidatesAt.slice(0, 10)} (${Math.round(i.shareOfConsented * 1000) / 10}% of those who consented)`,
    )
    .join("; ");
}

export const kind = {
  ...base,
  /**
   * CS-9: what the change would do to real traffic, from PUT /consent/settings?dryRun=1: the
   * events of the last 7 days that would be handled differently, by country. Writes nothing.
   */
  async note(ctx, d) {
    if (d.regions === undefined) return d.notices === undefined ? null : noticeNote(ctx, d);
    const r = (await ctx.call("PUT", `consent/settings?dryRun=1`, {
      orgId: ctx.org,
      propertyId: pid(ctx, d),
      regions: d.regions,
      ...(d.acknowledge !== undefined ? { acknowledge: d.acknowledge } : {}),
    })) as Impact | null;
    // an older server stores the change instead of answering a dry run: say nothing
    if (r?.dryRun !== true || r.windowDays === undefined) return null;
    if (!r.coverageDays)
      return `no impact estimate: no events were counted in the last ${r.windowDays} days`;
    const notice = d.notices === undefined ? null : await noticeNote(ctx, d);
    const top = (r.byCountry ?? [])
      .filter((c) => c.changedEvents > 0)
      .slice(0, 3)
      .map(
        (c) =>
          `${c.country}${c.subdivision ? `-${c.subdivision}` : ""} ${Math.round(c.share * 100)}%`,
      );
    const pct = Math.round((r.share ?? 0) * 1000) / 10;
    return (
      `would change how ${r.changedEvents ?? 0} of ${r.totalEvents ?? 0} events (${pct}%) of the last ` +
      `${r.coverageDays} day(s) are handled${top.length ? `: ${top.join(", ")}` : ""}` +
      (notice ? `; ${notice}` : "")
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
      acknowledge: {
        type: "array",
        maxItems: 1,
        items: { enum: ["gpc_below_required"] },
        description:
          'Guard rails you accept, for example ["gpc_below_required"]: needed to save a row for the US, a US subdivision or a group with US subdivisions that honours GPC for fewer purposes than the built-in three. Sent with every write; not read back, so a plan never shows it as drift.',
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
            purposeBasis: {
              type: "object",
              default: {},
              propertyNames: {
                enum: ["analytics", "personalization", "recommendations", "measurement"],
              },
              additionalProperties: {
                enum: ["legitimate_interest", "contract"],
              },
              description:
                "Purposes this region runs on legitimate_interest or contract instead of consent (CS-2): analytics, personalization, recommendations and measurement only. Left out: every purpose needs consent. An event for such a purpose is kept with no receipt unless the person denied it (the objection). advertising, research, clean_room and messaging are refused (422 basis_requires_consent). You, as controller, own the assessment.",
            },
            verifyConsentRef: {
              type: "boolean",
              default: false,
            },
            maxAgeDays: {
              type: ["integer", "null"],
              minimum: 1,
              maximum: 3650,
              description:
                "Days an answer given under this row counts, from the time it was given; past it the grant is expired. Omit or null for no expiry.",
            },
            ageOfConsent: {
              type: ["integer", "null"],
              minimum: 12,
              maximum: 18,
              description:
                "Below this age a person needs a parental receipt for every purpose that needs consent (CS-62). null or absent: the built-in table (a country's own age, 16 where it lists none).",
            },
          },
        },
      },
      notices: {
        type: "array",
        maxItems: 200,
        description:
          "The consent notice versions of this property (CS-18), one row per version. A material version asks everyone who answered under an older notice again once its graceDays are over. A property that lists any version uses its list instead of the org's. Omit to keep the live list; [] removes it.",
        items: {
          type: "object",
          required: ["version", "effectiveAt"],
          additionalProperties: false,
          properties: {
            version: { type: "string", minLength: 1, maxLength: 64 },
            effectiveAt: { type: "string", format: "date-time" },
            material: { type: "boolean", default: false },
            graceDays: { type: "integer", minimum: 0, maximum: 365, default: 0 },
            textHash: {
              type: ["string", "null"],
              pattern: "^[0-9a-f]{64}$",
              description: "SHA-256 of the notice text, lower-case hex.",
            },
          },
        },
      },
    },
  },
};
