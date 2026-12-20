import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { adapters, type Ctx, consentRegions, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

const P = "11111111-1111-1111-1111-111111111111";

function fake(answers: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    props: new Map([["web", P]]),
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      return answers[`${method} ${path}`] ?? null;
    },
  };
  return { ctx, calls };
}

describe("adapters for the routes other workstreams shipped (CFG-1)", () => {
  it("eventPolicy skips default policies and PUTs the document with defaults filled", async () => {
    const { ctx, calls } = fake({
      [`GET events/policy?propertyId=${P}`]: {
        propertyId: P,
        schemaMode: "warn",
        piiMode: "redact",
        vocabulary: "v1",
        rules: {},
        isDefault: false,
      },
    });
    const live = await adapters.eventPolicy.list(ctx, [{ name: P, property: "web" } as Item]);
    const doc = {
      schemaMode: "warn",
      piiMode: "redact",
      vocabulary: "v1",
      unknownEvents: null,
      unregisteredFields: null,
      rules: {},
      clockSkew: {},
      lateEvents: {},
      neverSample: null,
    };
    // what the policy kinds added since (oversize, the PII guard, URL parameters) is read with its defaults
    const guard = {
      oversize: "reject",
      piiRules: [],
      piiAllow: [],
      piiKinds: {},
      urlStripParams: null,
      piiSubjectIds: "warn",
      sensitiveItems: "keep",
      sensitiveAllow: [],
      lanes: [],
      securityLane: false,
      externalSubjects: { crossScopeMerge: false },
    };
    // PF-38, EV-106, EV-107, MK-50, MK-116: how fields read as aspects, refunds, returns and gift cards
    const revenue = {
      oversize: "reject",
      aspectsMode: "auto",
      refundedPurchases: "count",
      revenueRefundsBy: "purchase",
      returnEffects: {},
      revenueRules: { giftCards: "deferred" },
    };
    expect(live).toEqual([{ ...doc, ...guard, ...revenue, name: P, propertyId: P }]);
    const dflt = fake({ [`GET events/policy?propertyId=${P}`]: { isDefault: true } });
    expect(await adapters.eventPolicy.list(dflt.ctx, [{ name: P } as Item])).toEqual([]);
    const d = { name: P, property: "web", piiMode: "block" };
    await adapters.eventPolicy.update(ctx, d, live[0] as Item);
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: `events/policy?propertyId=${P}`,
      body: { ...doc, piiMode: "block" },
    });
    // EV-28: the clock-skew rule goes through
    await adapters.eventPolicy.update(
      ctx,
      { name: P, property: "web", clockSkew: { correct: false } },
      live[0] as Item,
    );
    expect(calls.at(-1)?.body).toMatchObject({ clockSkew: { correct: false } });

    // EV-67 / EV-68: the sampling key, the never-sample list and the over-budget mode go through
    await adapters.eventPolicy.update(
      ctx,
      {
        name: P,
        property: "web",
        neverSample: ["search"],
        rules: {
          page_view: { sampleRate: 0.25, sampleBy: "subject" },
          search: { dailyBudget: 10, onOverBudget: "quarantine" },
        },
      },
      live[0] as Item,
    );
    expect(calls.at(-1)?.body).toMatchObject({
      neverSample: ["search"],
      rules: {
        page_view: { sampleRate: 0.25, sampleBy: "subject" },
        search: { dailyBudget: 10, onOverBudget: "quarantine" },
      },
    });
    // EV-58: the unknown-event rule and a per-event mode go through
    await adapters.eventPolicy.update(
      ctx,
      {
        name: P,
        property: "web",
        unknownEvents: "warn",
        rules: { purchase: { schemaMode: "reject", piiMode: "block" } },
      },
      live[0] as Item,
    );
    expect(calls.at(-1)?.body).toMatchObject({
      unknownEvents: "warn",
      unregisteredFields: null,
      rules: { purchase: { schemaMode: "reject", piiMode: "block" } },
    });
    // EV-25: the late-event ages go through, and a file that leaves them out PUTs {} (journeys follow
    // lateAfterSeconds, destinations have no limit) instead of dropping the stored ones silently
    const ages = { journeysMaxAgeSeconds: 3600, destinationsMaxAgeSeconds: 3600 };
    await adapters.eventPolicy.update(
      ctx,
      { name: P, property: "web", lateEvents: ages },
      live[0] as Item,
    );
    expect(calls.at(-1)?.body).toMatchObject({ lateEvents: ages });
    await adapters.eventPolicy.update(ctx, { name: P, property: "web" }, live[0] as Item);
    expect(calls.at(-1)?.body).toMatchObject({ lateEvents: {} });
  });

  it("eventPolicy compares an omitted piiMode as redact, the API default", async () => {
    const { ctx, calls } = fake({});
    const live = { name: P, propertyId: P, piiMode: "redact" } as Item;
    await adapters.eventPolicy.update(ctx, { name: P, property: "web" }, live);
    expect(calls.at(-1)?.body).toMatchObject({ piiMode: "redact" });
  });

  it("schemas and schemaSettings key by property and event name (EV-57)", async () => {
    const own = { eventName: "purchase", propertyId: P, version: 1 };
    const org = { eventName: "purchase", propertyId: null, version: 2 };
    const { ctx, calls } = fake({
      "GET schemas": [org],
      [`GET schemas?propertyId=${P}`]: [org, own],
      "GET schemas/settings": [{ eventName: "purchase", compatibility: "minor", sensitive: {} }],
      [`GET schemas/settings?propertyId=${P}`]: [
        { eventName: "purchase", compatibility: "minor", sensitive: {} },
        { eventName: "purchase", propertyId: P, compatibility: "none", sensitive: {} },
      ],
    });
    const want = [{ name: "purchase", property: "web", propertyId: P }, { name: "purchase" }];
    const live = await adapters.schemas.list(ctx, want as Item[]);
    expect(live.map((r) => adapters.schemas.key(r))).toEqual(["org/purchase", `${P}/purchase`]);
    expect(adapters.schemas.key(want[0] as Item)).toBe(`${P}/purchase`);
    expect(adapters.schemas.key(want[1] as Item)).toBe("org/purchase");
    const sets = await adapters.schemaSettings.list(ctx, want as Item[]);
    expect(sets.map((r) => adapters.schemaSettings.key(r))).toEqual([
      "org/purchase",
      `${P}/purchase`,
    ]);
    // a property name resolves through ctx.props; the body carries propertyId, the name does not
    await adapters.schemas.create(ctx, { name: "purchase", property: "web", jsonSchema: {} });
    expect(calls.at(-1)).toEqual({
      method: "PUT",
      path: "schemas",
      body: { jsonSchema: {}, eventName: "purchase", propertyId: P },
    });
    await adapters.schemaSettings.create(ctx, { name: "purchase", propertyId: P });
    expect(calls.at(-1)?.body).toMatchObject({ eventName: "purchase", propertyId: P });
    await adapters.schemas.remove?.(ctx, { ...own, name: "purchase" });
    expect(calls.at(-1)).toMatchObject({
      method: "DELETE",
      path: `schemas?event=purchase&propertyId=${P}`,
    });
  });

  it("a schema's interestContext reaches PUT schemas (MK-6)", async () => {
    const { ctx, calls } = fake({});
    await adapters.schemas.create(ctx, { name: "listing_created", interestContext: "sell" });
    expect(calls.at(-1)).toEqual({
      method: "PUT",
      path: "schemas",
      body: { interestContext: "sell", eventName: "listing_created" },
    });
  });

  it("schemaSettings keys by event name and PUTs normalised purposes", async () => {
    const { ctx, calls } = fake({
      "GET schemas/settings": [{ eventName: "purchase", compatibility: "minor", sensitive: {} }],
    });
    const live = await adapters.schemaSettings.list(ctx);
    expect(live[0]?.name).toBe("purchase");
    // what a file that names none of them says: PF-38 follows the property, EV-60 has no renames
    const stored = {
      aspects: null,
      deprecated: null,
      aliases: [],
      fieldAliases: {},
      deprecatedFields: {},
    };
    await adapters.schemaSettings.create(ctx, {
      name: "signup",
      sensitive: { email: ["PURPOSE_SUPPORT"] },
    });
    expect(calls.at(-1)).toEqual({
      method: "PUT",
      path: "schemas/settings",
      body: {
        eventName: "signup",
        compatibility: "major",
        sensitive: { email: ["support"] },
        subjectMatter: {},
        interestSignal: "normal",
        interestSignalByRole: {},
        ...stored,
      },
    });
    // PF-18: how much the event builds interest, overall and per role
    await adapters.schemaSettings.update(ctx, {
      name: "listing_created",
      interestSignal: "none",
      interestSignalByRole: { buyer: "normal" },
    });
    expect(calls.at(-1)?.body).toMatchObject({
      eventName: "listing_created",
      interestSignal: "none",
      interestSignalByRole: { buyer: "normal" },
    });
    // fields that describe an item are sent as written (CS-59)
    await adapters.schemaSettings.update(ctx, {
      name: "*",
      subjectMatter: { title: "item", "items.brand": "item" },
    });
    expect(calls.at(-1)).toEqual({
      method: "PUT",
      path: "schemas/settings",
      body: {
        eventName: "*",
        compatibility: "major",
        sensitive: {},
        subjectMatter: { title: "item", "items.brand": "item" },
        interestSignal: "normal",
        interestSignalByRole: {},
        ...stored,
      },
    });
  });

  it("sdkConfig unwraps GET {config} and skips properties that never saved one", async () => {
    const { ctx } = fake({
      [`GET sdk-config?propertyId=${P}`]: { config: { enabled: false }, updatedAt: "t" },
    });
    const live = await adapters.sdkConfig.list(ctx, [{ name: P, property: "web" } as Item]);
    expect(live).toEqual([{ enabled: false, name: P, propertyId: P }]);
    const none = fake({ [`GET sdk-config?propertyId=${P}`]: { config: {}, updatedAt: null } });
    expect(await adapters.sdkConfig.list(none.ctx, [{ name: P, property: "web" } as Item])).toEqual(
      [],
    );
  });

  it("networkControls reads and replaces one property's controls, requireGroup included", async () => {
    const doc = { sharedEvents: ["item_viewed"], blockedEvents: [], requireGroup: true };
    const { ctx, calls } = fake({ [`GET properties/${P}/network`]: doc });
    const live = await adapters.networkControls.list(ctx, [{ name: P, property: "web" } as Item]);
    expect(live).toEqual([{ ...doc, name: P, propertyId: P }]);
    await adapters.networkControls.update(
      ctx,
      { name: P, property: "web", requireGroup: false, blockedEvents: ["search"] },
      live[0] as Item,
    );
    expect(calls.at(-1)).toEqual({
      method: "PUT",
      path: `properties/${P}/network`,
      body: { requireGroup: false, blockedEvents: ["search"] },
    });
  });

  it("consent PUTs {propertyId, regions} and reads back only the property's rows", async () => {
    const { ctx, calls } = fake({
      [`GET consent/settings?propertyId=${P}`]: {
        regions: [
          { propertyId: null, region: "*", mode: "opt_out" },
          {
            propertyId: P,
            region: "EU",
            mode: "opt_in",
            defaultPurposes: [],
            honorGpc: true,
            honorDnt: false,
            gpcRemoves: ["advertising", "clean_room", "research"],
            dntRemoves: ["advertising", "clean_room", "research"],
            verifyConsentRef: false,
            updatedAt: "t",
          },
        ],
      },
    });
    const d = { name: P, property: "web", regions: [{ region: "eu", mode: "opt_in" }] } as Item;
    const live = await adapters.consent.list(ctx, [d]);
    const desired = { ...d, propertyId: P };
    // Defaults and case are normalised, so YAML that omits them is in sync.
    expect(plan({ consent: [desired] }, { consent: live })).toEqual([]);
    await adapters.consent.update(ctx, desired, live[0] as Item);
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "consent/settings",
      body: { propertyId: P, regions: [{ region: "eu", mode: "opt_in" }] },
    });
  });

  it("consent compares purposeBasis as the API answers it (CS-2)", async () => {
    const { ctx } = fake({
      [`GET consent/settings?propertyId=${P}`]: {
        regions: [
          {
            propertyId: P,
            region: "DE",
            mode: "opt_in",
            defaultPurposes: [],
            honorGpc: true,
            honorDnt: false,
            gpcRemoves: ["advertising", "clean_room", "research"],
            dntRemoves: ["advertising", "clean_room", "research"],
            purposeBasis: { analytics: "contract", measurement: "legitimate_interest" },
            verifyConsentRef: false,
            updatedAt: "t",
          },
        ],
      },
    });
    const d = {
      name: P,
      property: "web",
      regions: [
        {
          region: "de",
          mode: "opt_in",
          // long names, order and a consent entry (the default) do not make a difference
          purposeBasis: {
            PURPOSE_MEASUREMENT: "legitimate_interest",
            analytics: "contract",
            personalization: "consent",
          },
        },
      ],
    } as Item;
    const live = await adapters.consent.list(ctx, [d]);
    const desired = { ...d, propertyId: P };
    expect(plan({ consent: [desired] }, { consent: live })).toEqual([]);
    const other = {
      ...desired,
      regions: [{ region: "DE", mode: "opt_in", purposeBasis: { analytics: "consent" } }],
    } as Item;
    expect(plan({ consent: [other] }, { consent: live })).not.toEqual([]);
  });

  it("consent manages the two per-property options and leaves out what the file does not name", async () => {
    const { ctx, calls } = fake({
      [`GET consent/settings?propertyId=${P}`]: {
        regions: [],
        cmpWithdrawal: "erase",
        onRevoke: "strip_purpose",
      },
    });
    const live = await adapters.consent.list(ctx, [
      { name: P, property: "web", propertyId: P } as Item,
    ]);
    expect(live[0]).toMatchObject({
      cmpWithdrawal: "erase",
      onRevoke: "strip_purpose",
      regions: [],
    });
    // a file that names only the options is in sync with them and does not touch the regions
    const same = { name: P, property: "web", propertyId: P, cmpWithdrawal: "erase" } as Item;
    expect(plan({ consent: [same] }, { consent: live })).toEqual([]);
    const drift = { ...same, cmpWithdrawal: "revoke", onRevoke: "keep" } as Item;
    const [change] = plan({ consent: [drift] }, { consent: live });
    expect(Object.keys(change?.fields ?? {}).sort()).toEqual(["cmpWithdrawal", "onRevoke"]);
    await adapters.consent.update(ctx, drift, live[0] as Item);
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "consent/settings",
      body: { propertyId: P, cmpWithdrawal: "revoke", onRevoke: "keep" },
    });
    expect(calls.at(-1)?.body).not.toHaveProperty("regions");
    // a property with no regions and both options at their defaults has nothing managed: no item
    const bare = fake({ [`GET consent/settings?propertyId=${P}`]: { regions: [] } });
    expect(await adapters.consent.list(bare.ctx, [same])).toEqual([]);
  });

  it("consentRegions sorts and fills API defaults", () => {
    expect(
      consentRegions([
        { region: "uk", mode: "opt_in" },
        { region: "*", mode: "opt_out", honorGpc: false },
        {
          region: "de",
          mode: "opt_in",
          gpcRemoves: ["Measurement", "advertising", "advertising"],
          dntRemoves: [],
        },
      ]),
    ).toEqual([
      {
        region: "*",
        mode: "opt_out",
        defaultPurposes: [],
        honorGpc: false,
        honorDnt: false,
        gpcRemoves: ["advertising", "clean_room", "research"],
        dntRemoves: ["advertising", "clean_room", "research"],
        purposeBasis: {},
        verifyConsentRef: false,
        ageOfConsent: null,
        maxAgeDays: null,
      },
      {
        region: "DE",
        mode: "opt_in",
        defaultPurposes: [],
        honorGpc: true,
        honorDnt: false,
        // sorted and without repeats, as the API answers; [] stays empty (nothing removed)
        gpcRemoves: ["advertising", "measurement"],
        dntRemoves: [],
        purposeBasis: {},
        verifyConsentRef: false,
        ageOfConsent: null,
        maxAgeDays: null,
      },
      {
        region: "UK",
        mode: "opt_in",
        defaultPurposes: [],
        honorGpc: true,
        honorDnt: false,
        gpcRemoves: ["advertising", "clean_room", "research"],
        dntRemoves: ["advertising", "clean_room", "research"],
        purposeBasis: {},
        verifyConsentRef: false,
        ageOfConsent: null,
        maxAgeDays: null,
      },
    ]);
  });

  it("experiments POST with propertyId and PATCH design fields by id", async () => {
    const { ctx, calls } = fake({});
    const d = {
      name: "checkout-test",
      property: "web",
      flagKey: "checkout",
      primaryMetric: "purchase",
    } as Item;
    await adapters.experiments.create(ctx, d);
    expect(calls[0]).toEqual({
      method: "POST",
      path: "experiments",
      body: {
        name: "checkout-test",
        flagKey: "checkout",
        primaryMetric: "purchase",
        propertyId: P,
      },
    });
    await adapters.experiments.update(
      ctx,
      { ...d, propertyId: P },
      { name: "checkout-test", id: "e1" },
    );
    expect(calls[1]).toEqual({
      method: "PATCH",
      path: "experiments/e1",
      body: { name: "checkout-test", primaryMetric: "purchase" },
    });
  });

  it("catalog upserts by name and deletes by ?name", async () => {
    const { ctx, calls } = fake({});
    await adapters.catalog.create(ctx, { name: "shop", description: "Products" } as Item);
    await adapters.catalog.remove?.(ctx, { name: "shop" } as Item);
    expect(calls).toEqual([
      { method: "PUT", path: "catalogs", body: { name: "shop", description: "Products" } },
      { method: "DELETE", path: "catalogs?name=shop", body: undefined },
    ]);
  });

  it("catalog sends the sell score setting with its default horizon and compares only the setting (MK-38)", async () => {
    const { ctx, calls } = fake({
      "GET catalogs": [
        {
          name: "shop",
          description: "",
          sellScore: {
            enabled: true,
            horizonDays: 30,
            status: "trained",
            auc: 0.71,
            examples: 900,
          },
        },
      ],
    });
    const live = await adapters.catalog.list(ctx, []);
    expect(live[0]?.sellScore).toEqual({ enabled: true, horizonDays: 30 });
    const d = { name: "shop", sellScore: { enabled: true } } as Item;
    // the YAML leaves the horizon out and the API reports 30: no drift
    expect(adapters.catalog.view?.(d).sellScore).toEqual(live[0]?.sellScore);
    await adapters.catalog.update(ctx, d, live[0] as Item);
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "catalogs",
      body: { name: "shop", description: "", sellScore: { enabled: true, horizonDays: 30 } },
    });
  });

  it("catalog reads and writes the manual complement map, and leaves it alone when the file does not state it (RC-63)", async () => {
    const { ctx, calls } = fake({
      "GET catalogs": [{ name: "shop", description: "" }],
      "GET catalogs/complements?catalog=shop": {
        catalog: "shop",
        map: { Tops: ["Bottoms", "Shoes"] },
        learned: { tops: [{ category: "bottoms", score: 1, support: 9 }] },
      },
    });
    const live = await adapters.catalog.list(ctx, []);
    expect(live[0]?.complements).toEqual({ Tops: ["Bottoms", "Shoes"] });
    expect(adapters.catalog.compare).toContain("complements");
    calls.length = 0;
    await adapters.catalog.update(ctx, { name: "shop" } as Item, live[0] as Item);
    expect(calls.map((c) => c.path)).toEqual(["catalogs"]);
    await adapters.catalog.update(
      ctx,
      { name: "shop", complements: { Tops: ["Shoes"] } } as Item,
      live[0] as Item,
    );
    expect(calls.at(-1)).toEqual({
      method: "PUT",
      path: "catalogs/complements",
      body: { catalog: "shop", map: { Tops: ["Shoes"] }, mode: "replace" },
    });
  });

  it("recommendation slots upsert by name; feeds key by catalog:url and update in place", async () => {
    const { ctx, calls } = fake({});
    const slot = { name: "home", catalog: "shop", strategy: "for_you" } as Item;
    await adapters.recommendationSlots.create(ctx, slot);
    await adapters.recommendationSlots.remove?.(ctx, slot);
    const feed = { catalog: "shop", url: "https://x.test/f.xml", format: "product_xml" };
    expect(adapters.catalogFeeds.key({ ...feed, name: "" })).toBe("shop:https://x.test/f.xml");
    const wanted = {
      ...feed,
      name: "",
      mode: "upsert",
      everyMinutes: 5,
      fieldMap: { owner: "custom_label_0" },
    };
    await adapters.catalogFeeds.update(ctx, wanted, { ...feed, name: "", id: "f1" });
    // one PATCH of the settings; the key (catalog:url) and the id stay, no DELETE + POST
    expect(calls).toEqual([
      { method: "PUT", path: "catalogs/slots", body: slot },
      { method: "DELETE", path: "catalogs/slots?name=home", body: undefined },
      {
        method: "PATCH",
        path: "catalogs/feeds?id=f1",
        body: {
          format: "product_xml",
          mode: "upsert",
          everyMinutes: 5,
          fieldMap: { owner: "custom_label_0" },
        },
      },
    ]);
  });

  it("warehouse connections never compare secrets and replace on config change", async () => {
    const live = [
      { name: "dw", id: "c1", driver: "postgres", config: {}, secretKeys: ["dsn"] },
    ] as Item[];
    const same = {
      name: "dw",
      driver: "postgres",
      config: {},
      secrets: { dsn: "postgres://x" },
    } as Item;
    expect(plan({ warehouseConnections: [same] }, { warehouseConnections: live })).toEqual([]);
    const { ctx, calls } = fake({});
    await adapters.warehouseConnections.update(ctx, { ...same, driver: "mysql" }, live[0] as Item);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "DELETE warehouse/connections/c1",
      "POST warehouse/connections",
    ]);
  });
});

describe("profile config (PRO-11, PRO-13)", () => {
  it("computedTraits maps field <-> property and is in sync when unchanged", async () => {
    const { ctx, calls } = fake({
      "GET computed-traits": [
        {
          name: "order_value_30d",
          event: "order",
          where: [],
          property: "total",
          agg: "sum",
          windowDays: 30,
          createdAt: "t",
        },
      ],
    });
    const live = await adapters.computedTraits.list(ctx);
    const d = {
      name: "order_value_30d",
      event: "order",
      field: "total",
      agg: "sum",
      windowDays: 30,
    } as Item;
    expect(plan({ computedTraits: [d] }, { computedTraits: live })).toEqual([]);
    await adapters.computedTraits.create(ctx, { ...d, windowDays: 7 });
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "computed-traits",
      body: { name: "order_value_30d", property: "total", where: [], windowDays: 7 },
    });
    expect((calls.at(-1)?.body as Record<string, unknown> | undefined)?.field).toBeUndefined();
  });

  it("computedTraits takes events, a formula and a lifetime window (PF-82, PF-83)", async () => {
    const { ctx, calls } = fake({
      "GET computed-traits": [
        {
          name: "orders",
          events: ["purchase", "order_completed"],
          where: [],
          agg: "count",
          windowDays: null,
          createdAt: "t",
        },
        { name: "sell_through", agg: "formula", formula: "sold / listed", createdAt: "t" },
      ],
    });
    const live = await adapters.computedTraits.list(ctx);
    const orders = {
      name: "orders",
      events: ["purchase", "order_completed"],
      agg: "count",
      windowDays: null,
    } as Item;
    const formula = { name: "sell_through", formula: "sold / listed" } as Item;
    expect(plan({ computedTraits: [orders, formula] }, { computedTraits: live })).toEqual([]);
    const changed = plan(
      { computedTraits: [{ ...formula, formula: "sold / (listed + 1)" } as Item] },
      { computedTraits: live },
    );
    expect(changed[0]?.fields).toMatchObject({ formula: expect.anything() });
    await adapters.computedTraits.create(ctx, formula);
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "computed-traits",
      body: { name: "sell_through", formula: "sold / listed" },
    });
  });

  it("warehouseExports resolve the connection by name, pause in place, replace on design change", async () => {
    const C = "22222222-2222-2222-2222-222222222222";
    const { ctx, calls } = fake({
      "GET warehouse/connections": [{ id: C, name: "lake" }],
      "GET warehouse/exports": [
        {
          id: "x1",
          name: "profiles-hourly",
          connectionId: C,
          dataset: "profiles",
          format: "ndjson.gz",
          prefix: "",
          purpose: "analytics",
          intervalSeconds: 3600,
          active: true,
        },
      ],
      "POST warehouse/exports": { id: "x2" },
    });
    const live = await adapters.warehouseExports.list(ctx);
    expect(live[0]?.connection).toBe("lake");
    const d = {
      name: "profiles-hourly",
      connection: "lake",
      dataset: "profiles",
      intervalSeconds: 3600,
    } as Item;
    expect(plan({ warehouseExports: [d] }, { warehouseExports: live })).toEqual([]);
    await adapters.warehouseExports.update(ctx, { ...d, active: false }, live[0] as Item);
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", body: { active: false } });
    await adapters.warehouseExports.update(ctx, { ...d, intervalSeconds: 900 }, live[0] as Item);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toContain("DELETE warehouse/exports/x1");
    expect(calls.at(-1)).toMatchObject({
      method: "POST",
      body: { connectionId: C, intervalSeconds: 900 },
    });
  });
});

describe("org singletons (K1, PREF-4)", () => {
  it("memberPolicy reads GET and PUTs the purposes; spelling and order do not drift", async () => {
    const { ctx, calls } = fake({
      "GET consent/member-policy": {
        allowedPurposes: ["analytics", "security"],
        networkSharing: false,
        licensing: false,
      },
    });
    const live = await adapters.memberPolicy.list(ctx);
    const d = { name: "default", allowedPurposes: ["PURPOSE_SECURITY", "analytics"] } as Item;
    expect(plan({ memberPolicy: [d] }, { memberPolicy: live })).toEqual([]);
    await adapters.memberPolicy.update(ctx, { ...d, allowedPurposes: ["ads"] });
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "consent/member-policy",
      body: { allowedPurposes: ["ads"], licensing: false },
    });
  });

  it("org reads the notice contacts from GET /orgs/{id} and PATCHes all four categories (F-P37)", async () => {
    const O = "22222222-2222-2222-2222-222222222222";
    const { ctx, calls } = fake({
      [`GET orgs/${O}`]: {
        id: O,
        contacts: {
          technical: ["oncall@example.com"],
          billing: [],
          security: ["sec@example.com", "a@example.com"],
          privacy: [],
        },
      },
    });
    ctx.org = O;
    const live = await adapters.org.list(ctx, []);
    // spelling, order and a category left out do not drift
    const d = {
      name: "default",
      contacts: {
        security: ["A@example.com", "sec@example.com"],
        technical: ["oncall@example.com"],
      },
    } as Item;
    expect(plan({ org: [d] }, { org: live })).toEqual([]);
    const next = { name: "default", contacts: { billing: ["b@example.com"] } } as Item;
    await adapters.org.update(ctx, next, live[0] as Item);
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      path: `orgs/${O}`,
      body: {
        contacts: { technical: [], billing: ["b@example.com"], security: [], privacy: [] },
      },
    });
    // without an org the kind says what is missing instead of calling the API
    await expect(adapters.org.list({ ...ctx, org: undefined }, [])).rejects.toThrow(/needs an org/);
  });

  it("preferenceCentre fills defaults so a partial YAML map is in sync", async () => {
    const { ctx, calls } = fake({
      "GET consent/preference-centre": {
        orgId: "o",
        name: "Org",
        title: null,
        logoUrl: null,
        accent: "#112233",
        background: null,
        text: null,
        theme: "auto",
        frameAncestors: [],
      },
    });
    const live = await adapters.preferenceCentre.list(ctx);
    const d = { name: "default", accent: "#112233" } as Item;
    expect(plan({ preferenceCentre: [d] }, { preferenceCentre: live })).toEqual([]);
    await adapters.preferenceCentre.update(ctx, { ...d, theme: "dark" });
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "consent/preference-centre",
      body: { accent: "#112233", theme: "dark", frameAncestors: [] },
    });
  });

  it("preferenceCentre sends the consent and language keys only when the file has them (CS-50)", async () => {
    const live = {
      orgId: "o",
      name: "Org",
      title: null,
      logoUrl: null,
      accent: null,
      background: null,
      text: null,
      theme: "auto",
      frameAncestors: [],
      consentMode: "handoff",
      strings: { fr: { title: "Vos données" } },
    };
    const { ctx, calls } = fake({ "GET consent/preference-centre": live });
    const have = await adapters.preferenceCentre.list(ctx);
    // a file that leaves them out is in sync with a server that has them
    const bare = { name: "default" } as Item;
    expect(plan({ preferenceCentre: [bare] }, { preferenceCentre: have })).toEqual([]);
    await adapters.preferenceCentre.update(ctx, { ...bare, accent: "#112233" });
    const body = calls.at(-1)?.body as Record<string, unknown>;
    expect(body).toMatchObject({ accent: "#112233" });
    for (const k of [
      "consentMode",
      "consentHandoffUrl",
      "defaultLocale",
      "strings",
      "purposeLabels",
      "scoringToggle",
    ])
      expect(body).not.toHaveProperty(k);
    await adapters.preferenceCentre.update(ctx, {
      ...bare,
      consentMode: "toggles",
      defaultLocale: "fr",
    } as Item);
    expect(calls.at(-1)?.body).toMatchObject({ consentMode: "toggles", defaultLocale: "fr" });
    await adapters.preferenceCentre.update(ctx, { ...bare, scoringToggle: false } as Item);
    expect(calls.at(-1)?.body).toMatchObject({ scoringToggle: false });
  });

  it("profilePanel fills defaults so a partial YAML map is in sync (PF-16)", async () => {
    const { ctx, calls } = fake({
      "GET profiles/panel/layout": { orgId: "o", include: ["groups"], traits: [], top: 5 },
    });
    const live = await adapters.profilePanel.list(ctx);
    const d = { name: "default", include: ["groups"] } as Item;
    expect(plan({ profilePanel: [d] }, { profilePanel: live })).toEqual([]);
    await adapters.profilePanel.update(ctx, { ...d, traits: ["plan"] });
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "profiles/panel/layout",
      body: { include: ["groups"], traits: ["plan"], top: 5 },
    });
  });
});

describe("destinations: typed config, settings and PATCH (IN-19)", () => {
  const live = {
    id: "d1",
    name: "ads",
    catalogId: "ads.meta_capi",
    enabled: true,
    // the new read shape: a digest per secret key in config, public keys in clear in settings
    config: { access_token: createHash("sha256").update("tok-1").digest("hex") },
    settings: {
      pixel_id: "123456",
      access_token: { set: true, last4: "tok1", setAt: "2026-12-19T00:00:00Z" },
    },
    delivery: { maxBatch: 1, ordering: "none" },
  };
  const want = (over: Record<string, unknown> = {}) =>
    ({
      name: "ads",
      catalogId: "ads.meta_capi",
      config: { pixel_id: 123456, access_token: "tok-1" },
      ...over,
    }) as Item;

  it("reads public keys from settings and compares a number with its text", async () => {
    const { ctx } = fake({ "GET destinations": { items: [live] } });
    const [row] = await adapters.destinations.list(ctx, []);
    expect(row?.config).toEqual({
      access_token: createHash("sha256").update("tok-1").digest("hex"),
      pixel_id: createHash("sha256").update("123456").digest("hex"),
    });
    expect(plan({ destinations: [want()] }, { destinations: [row as Item] })).toEqual([]);
  });

  it("rotating one secret sends a PATCH with that key alone", async () => {
    const { ctx, calls } = fake({ "GET destinations": { items: [live] } });
    const [row] = await adapters.destinations.list(ctx, []);
    await adapters.destinations.update(
      ctx,
      want({ config: { pixel_id: 123456, access_token: "tok-2" } }),
      row as Item,
    );
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      path: "destinations/d1",
      body: {
        config: { access_token: "tok-2" },
        acceptTestEvents: false,
        regions: [],
        filter: null,
      },
    });
  });

  it("a key the file dropped is removed with null, and a delivery policy is sent whole", async () => {
    const { ctx, calls } = fake({ "GET destinations": { items: [live] } });
    const [row] = await adapters.destinations.list(ctx, []);
    await adapters.destinations.update(
      ctx,
      want({
        config: { access_token: "tok-1" },
        regions: ["eu"],
        delivery: { maxBatch: 50, ordering: "per_subject" },
      }),
      row as Item,
    );
    expect((calls.at(-1)?.body as Record<string, unknown>)?.config).toEqual({ pixel_id: null });
    expect(calls.at(-1)?.body).toMatchObject({
      regions: ["eu"],
      delivery: { maxBatch: 50, maxPerSecond: 0, ordering: "per_subject" },
    });
  });

  it("a delivery policy that names part of it compares against the full answer", async () => {
    const { ctx } = fake({ "GET destinations": { items: [live] } });
    const [row] = await adapters.destinations.list(ctx, []);
    expect(
      plan(
        { destinations: [want({ delivery: { ordering: "none" } })] },
        { destinations: [row as Item] },
      ),
    ).toEqual([]);
    const [c] = plan(
      { destinations: [want({ delivery: { maxBatch: 20 } })] },
      { destinations: [row as Item] },
    );
    expect(c).toMatchObject({ op: "update", kind: "destinations" });
  });
});

describe("recommendation slots: defaults the API fills (RC-81, RC-83)", () => {
  it("shows no drift for a goal without match or a partial attribution", () => {
    const live = {
      name: "home",
      catalog: "c",
      attribution: { clickWindowDays: 14, viewWindowDays: 1 },
      goals: [{ event: "item_saved", match: "item" }],
      primaryGoal: "item_saved",
    };
    const d = {
      name: "home",
      catalog: "c",
      attribution: { clickWindowDays: 14 },
      goals: [{ event: "item_saved" }],
      primaryGoal: "item_saved",
    };
    expect(plan({ recommendationSlots: [d] }, { recommendationSlots: [live as Item] })).toEqual([]);
  });
});
