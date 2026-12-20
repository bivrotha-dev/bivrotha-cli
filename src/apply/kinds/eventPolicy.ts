import { type Adapter, eventPolicyView, perProperty } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 240;

// EV-5 / EV-13 / EV-67 / EV-68: PII mode, schema mode, sampling (by event, subject or session), the never-sample list and daily budgets (drop, hold or sample past them) per property.
/** The event policy with the API's defaults, the PII guard (EV-65, EV-66) included. */
const view = (d: Record<string, unknown>) => ({
  ...eventPolicyView(d),
  piiRules: d.piiRules ?? [],
  piiAllow: d.piiAllow ?? [],
  piiKinds: d.piiKinds ?? {},
  // null = the default parameter list, [] = no stripping
  urlStripParams: d.urlStripParams ?? null,
  piiSubjectIds: d.piiSubjectIds ?? "warn",
  // MK-51: a sensitive term only in a title, name, category or description keeps the event
  sensitiveItems: d.sensitiveItems ?? "keep",
  sensitiveAllow: d.sensitiveAllow ?? [],
  // MK-66 / MK-99: no lane and no security lane unless the file sets them (the PUT replaces them)
  lanes: d.lanes ?? [],
  securityLane: d.securityLane ?? false,
  // MK-50: the PUT replaces it, so a file that leaves it out goes back to the built-in table
  returnEffects: d.returnEffects ?? {},
  // MK-65: the PUT replaces it, so a file that leaves it out must not switch an enabled setting off
  externalSubjects: d.externalSubjects ?? { crossScopeMerge: false },
});

export const kind = perProperty("events/policy", "event policy API (EV-5, EV-13)", {
  // A property that never saved a policy answers the defaults with isDefault: nothing live.
  read: (doc) =>
    doc.isDefault
      ? null
      : {
          schemaMode: doc.schemaMode,
          piiMode: doc.piiMode,
          vocabulary: doc.vocabulary,
          sessionTimeoutSeconds: doc.sessionTimeoutSeconds,
          lateEvents: doc.lateEvents ?? {},
          unknownEvents: doc.unknownEvents ?? null,
          unregisteredFields: doc.unregisteredFields ?? null,
          oversize: doc.oversize ?? "reject",
          piiRules: doc.piiRules ?? [],
          piiAllow: doc.piiAllow ?? [],
          piiKinds: doc.piiKinds ?? {},
          urlStripParams: doc.urlStripParams ?? null,
          piiSubjectIds: doc.piiSubjectIds ?? "warn",
          sensitiveItems: doc.sensitiveItems ?? "keep",
          sensitiveAllow: doc.sensitiveAllow ?? [],
          lanes: doc.lanes ?? [],
          securityLane: doc.securityLane ?? false,
          externalSubjects: doc.externalSubjects ?? { crossScopeMerge: false },
          rules: doc.rules ?? {},
          clockSkew: doc.clockSkew ?? {},
          neverSample: doc.neverSample ?? null,
          aspectsMode: doc.aspectsMode ?? "auto",
          refundedPurchases: doc.refundedPurchases ?? "count",
          revenueRefundsBy: doc.revenueRefundsBy ?? "purchase",
          returnEffects: doc.returnEffects ?? {},
          revenueRules: doc.revenueRules ?? { giftCards: "deferred" },
        },
  body: (d) => view(d),
  view: (d) => ({ ...d, ...view(d) }),
}) satisfies Adapter;

const returnEffect = {
  type: "object",
  additionalProperties: false,
  description:
    "What a return for one reason undoes (MK-50). A missing key takes the default of the reason.",
  properties: {
    purchased: { enum: ["remove", "keep"] },
    interest: { type: "number", minimum: 0, maximum: 1 },
    size: { enum: ["keep", "remove", "negative"] },
    boughtTogether: { enum: ["remove", "keep"] },
  },
};

/** JSON Schema of the `eventPolicy` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The event policy of one property (EV-5, EV-13): PUT /events/policy?propertyId= replaces it. Omitted fields take the API defaults (warn, redact, v1, 1800 s session timeout, no rules, no PII rules, the default URL parameter list).",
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
      schemaMode: {
        enum: ["off", "warn", "quarantine", "reject"],
      },
      piiMode: {
        enum: ["off", "flag", "redact", "block"],
        description:
          "Whether personal data in attributes is flagged, redacted or refused. New properties start on redact (email, phone, card, IP address, IBAN, national id, API key or token, address and name fields); a property that existed before keeps flag (CS-60).",
      },
      vocabulary: {
        const: "v1",
      },
      sessionTimeoutSeconds: {
        type: "integer",
        description: "Inactivity in seconds that ends a session (EV-22). Default 1800.",
        minimum: 60,
        maximum: 86400,
      },
      lateEvents: {
        type: "object",
        description:
          "What an old event may trigger (EV-25). lateAfterSeconds (60 to 86400, default 3600) and action (mark or profile_only) say when an event is late; journeysMaxAgeSeconds (60 to 34128000) replaces lateAfterSeconds for the property; destinationsMaxAgeSeconds (60 to 34128000) keeps events older than that out of ads, CRM, chat and automation destinations (null: no limit).",
        additionalProperties: false,
        properties: {
          lateAfterSeconds: { type: "integer", minimum: 60, maximum: 86400 },
          action: { enum: ["mark", "profile_only"] },
          journeysMaxAgeSeconds: { type: ["integer", "null"], minimum: 60, maximum: 34128000 },
          destinationsMaxAgeSeconds: { type: ["integer", "null"], minimum: 60, maximum: 34128000 },
        },
      },
      unknownEvents: {
        enum: ["allow", "warn", "quarantine", "reject", null],
        description:
          "What to do with an event whose name no schema covers (EV-58); null follows schemaMode.",
      },
      unregisteredFields: {
        enum: ["allow", "warn", "quarantine", "reject", null],
        description:
          "What to do with fields an event's schema does not list (EV-58); null follows schemaMode.",
      },
      clockSkew: {
        type: "object",
        description:
          "How sentAt corrects occurredAt (EV-28): correct false accepts sentAt and ignores it; maxSeconds is the largest clock difference corrected (default 86400), past which occurredAt is kept as sent and the receipt says skewIgnored.",
        additionalProperties: false,
        properties: {
          correct: { type: "boolean" },
          maxSeconds: { type: "integer", minimum: 60, maximum: 2592000 },
        },
      },
      oversize: {
        enum: ["reject", "truncate"],
        description:
          "What to do with a string over 4096 characters (EV-43): reject the event (default) or cut the string and warn (receipt rule truncated).",
      },
      sensitiveItems: {
        enum: ["keep", "quarantine"],
        description:
          "A sensitive term only in a field that describes an item (title, name, category, description; brand is never scanned under keep) (MK-51): keep (default) stores and counts the event, builds no interest and keeps it inside your org; quarantine holds it back as before. A term in any other field always quarantines.",
      },
      sensitiveAllow: {
        type: "array",
        description:
          "Terms of the sensitive-term list you accept in those item fields (MK-51), lower case, at most 200, for example kids. Free text still quarantines them. Changes are on the audit trail.",
        maxItems: 200,
        items: { type: "string", minLength: 1, maxLength: 64 },
      },
      lanes: {
        type: "array",
        description:
          "Lawful-basis lanes (MK-66): events of a named server source that are kept for analytics, measurement and security without a consent receipt, on the basis you declare as controller (contract or legitimate_interest). At most 50 lanes, one per source; each lists 1 to 50 exact event names. Never personalization, recommendations, advertising or sharing. Needs the consent permission and is audited. See docs/consent/lawful-basis.md.",
        maxItems: 50,
        items: {
          type: "object",
          required: ["source", "basis", "purposes", "events"],
          additionalProperties: false,
          properties: {
            source: { type: "string", minLength: 1, maxLength: 64 },
            basis: { enum: ["contract", "legitimate_interest"] },
            purposes: {
              type: "array",
              minItems: 1,
              items: { enum: ["analytics", "measurement", "security"] },
            },
            events: {
              type: "array",
              minItems: 1,
              maxItems: 50,
              items: { type: "string", minLength: 1, maxLength: 128 },
            },
            subjects: { enum: ["external", "any"], default: "external" },
            scope: { enum: ["property", "group"], default: "property" },
            retentionDays: { type: "integer", minimum: 1, maximum: 395, default: 180 },
            fields: {
              type: "array",
              maxItems: 100,
              items: { type: "string", minLength: 1, maxLength: 128 },
              description:
                "Attribute names the lane keeps; any other attribute on a listed event is refused (rule lane_free_text).",
            },
          },
        },
      },
      securityLane: {
        type: "boolean",
        default: false,
        description:
          "Security lane (MK-99): every event of the property also carries the security purpose, so a visitor who gave no answer is kept for fraud and abuse checks, with security-only values readable with purpose=security. Off by default. Needs the consent permission.",
      },
      externalSubjects: {
        type: "object",
        description:
          "External subjects, people known only by an id of another system (MK-65). crossScopeMerge true: an external subject's verified email or phone merges its profiles across scopes (the same buyer at two stores becomes one profile); false (default): only inside one scope. Needs the consent permission to change.",
        additionalProperties: false,
        properties: {
          crossScopeMerge: { type: "boolean", default: false },
        },
      },
      piiRules: {
        type: "array",
        description:
          "Your own PII patterns (EV-65), at most 20: a match reports as pii:<name> and acts by the rule's own action. RE2 syntax: no lookaround, no backreferences.",
        maxItems: 20,
        items: {
          type: "object",
          required: ["name", "pattern", "action"],
          additionalProperties: false,
          properties: {
            name: { type: "string", pattern: "^[a-z][a-z0-9_]{0,31}$" },
            pattern: { type: "string", minLength: 1, maxLength: 256 },
            action: { enum: ["off", "flag", "redact", "block"] },
          },
        },
      },
      piiAllow: {
        type: "array",
        description:
          "Field paths the PII guard skips (EV-65), at most 200: attributes.support_email, attributes.items[].contact, context.pageUrl, eventName. * matches one segment.",
        maxItems: 200,
        items: { type: "string" },
      },
      piiKinds: {
        type: "object",
        description:
          "Per-kind action that overrides piiMode (EV-65): redact secrets while only flagging emails.",
        additionalProperties: false,
        properties: {
          email: { enum: ["off", "flag", "redact", "block"] },
          phone: { enum: ["off", "flag", "redact", "block"] },
          card: { enum: ["off", "flag", "redact", "block"] },
          secret: { enum: ["off", "flag", "redact", "block"] },
          ip: { enum: ["off", "flag", "redact", "block"] },
        },
      },
      urlStripParams: {
        type: ["array", "null"],
        description:
          "Query and fragment parameters removed from context.pageUrl and context.referrer (EV-66), at most 50, case-insensitive. null = the default list (email, e-mail, token, code, key, password, auth, access_token, id_token, session); [] turns it off.",
        maxItems: 50,
        items: { type: "string", minLength: 1, maxLength: 100 },
      },
      piiSubjectIds: {
        enum: ["warn", "block"],
        description:
          "What a PII-shaped subject.accountId or propertyIdScoped does (EV-66): warn (default) or refuse the event.",
      },
      aspectsMode: {
        enum: ["auto", "explicit", "off"],
        default: "auto",
        description:
          "How the fields of this property's events are read as aspects (PF-38). auto reads full aspect keys, retired names and objects named after an aspect domain; explicit reads only full keys and the schema fields annotated x-aspect; off reads nothing, identify traits included. An event's own aspects setting (schemaSettings) wins.",
      },
      refundedPurchases: {
        enum: ["count", "exclude"],
        default: "count",
        description:
          "What a fully refunded or cancelled purchase counts for (EV-107). count (default): it stays a conversion. exclude: experiments, funnels, attribution, lookalike seeds and outcomes, prediction labels and recommendation signals leave it out. Revenue and lifetime value are net of refunds either way.",
      },
      revenueRefundsBy: {
        enum: ["purchase", "refund"],
        default: "purchase",
        description:
          "The period the revenue report puts a refund in (EV-106): that of its purchase (default) or that of the refund's own date.",
      },
      returnEffects: {
        type: "object",
        additionalProperties: false,
        default: {},
        description:
          "What a returned purchase undoes, by reason (MK-50): did_not_fit, not_as_described, damaged, wrong_item, not_authentic, changed_mind, late, other, each {purchased, interest, size, boughtTogether}. {} uses the built-in table.",
        properties: Object.fromEntries(
          [
            "did_not_fit",
            "not_as_described",
            "damaged",
            "wrong_item",
            "not_authentic",
            "changed_mind",
            "late",
            "other",
          ].map((r) => [r, returnEffect]),
        ),
      },
      revenueRules: {
        type: "object",
        additionalProperties: false,
        description:
          "How the revenue report treats what is not an ordinary sale (MK-116). giftCards: deferred (default) leaves the sale of a gift card out of revenue and counts what is spent on purchases; at_sale counts the sale and not the spend. Read from the stored events, so a change moves past totals.",
        properties: { giftCards: { enum: ["deferred", "at_sale"], default: "deferred" } },
      },
      neverSample: {
        type: ["array", "null"],
        description:
          "Events no sampling rule applies to (EV-67), up to 200 names. null: identify, traits, group and every event with a money revenue field. [] exempts nothing. A rule that gives a listed event a sampleRate is refused (never_sample_conflict).",
        maxItems: 200,
        items: { type: "string" },
      },
      rules: {
        type: "object",
        description:
          "Event name (or *) -> sampling, daily budget and the event's own schema and PII mode.",
        maxProperties: 500,
        propertyNames: {
          pattern: "^(\\*|[a-z][a-z0-9_.]{0,63})$",
        },
        additionalProperties: {
          type: "object",
          additionalProperties: false,
          properties: {
            sampleRate: {
              type: "number",
              minimum: 0,
              maximum: 1,
            },
            sampleBy: {
              enum: ["event", "subject", "session"],
              description:
                "What the sample rate hashes (EV-67): the event id (default), the person (subject) or the session. subject keeps a person's events together, so funnels stay whole.",
            },
            dailyBudget: {
              type: "integer",
              minimum: 1,
              maximum: 1000000000,
            },
            onOverBudget: {
              enum: ["drop", "quarantine", "sample"],
              description:
                "What happens to an event past dailyBudget (EV-68): dropped (default), held in quarantine (up to 5 times the budget, released with POST /events/quarantine/release) or sampled at overBudgetSampleRate. Needs dailyBudget.",
            },
            overBudgetSampleRate: {
              type: "number",
              minimum: 0,
              maximum: 1,
              description: "The share kept with onOverBudget sample (default 0.1).",
            },
            schemaMode: {
              enum: ["off", "warn", "quarantine", "reject"],
            },
            piiMode: {
              enum: ["off", "flag", "redact", "block"],
            },
          },
        },
      },
    },
  },
};
