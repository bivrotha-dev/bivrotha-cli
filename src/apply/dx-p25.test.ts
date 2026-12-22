import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toConfig } from "../commands/config.ts";
import { type Api, applyChanges, fetchLive } from "./client.ts";
import { APPLY_ORDER, adapter, adapters, type Ctx, type Item, KINDS } from "./kinds.ts";
import { configFromRaw, plan, summarize } from "./plan.ts";
import { dueRotations, formatDue, rotateDue, secretName } from "./rotation.ts";

/** DX-67: the kinds the file could not express: webhooks, reports, roles, keys and the rest. */

const P = "11111111-1111-1111-1111-111111111111";
const ORG = "22222222-2222-2222-2222-222222222222";

function fake(answers: Record<string, unknown> = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    org: ORG,
    props: new Map([["web", P]]),
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      const a = answers[`${method} ${path}`];
      return typeof a === "function" ? (a as () => unknown)() : (a ?? null);
    },
  };
  return { ctx, calls };
}
const last = (c: { method: string; path: string; body?: unknown }[]) => c[c.length - 1];

describe("DX-67 kinds are in the table, in dependency order", () => {
  const NEW = [
    "webhooks",
    "reports",
    "dashboards",
    "roles",
    "serviceAccounts",
    "hostnames",
    "alertChannels",
    "lookalike",
    "lookalikeSeeds",
    "mappings",
    "aspectOverrides",
    "journeySettings",
    "keys",
  ] as const;
  it("each kind is registered and what it names is written first", () => {
    for (const k of NEW) expect(KINDS).toContain(k);
    const at = (k: string) => APPLY_ORDER.indexOf(k as (typeof KINDS)[number]);
    expect(at("reports")).toBeLessThan(at("dashboards"));
    expect(at("roles")).toBeLessThan(at("serviceAccounts"));
    expect(at("audiences")).toBeLessThan(at("lookalikeSeeds"));
    expect(at("properties")).toBeLessThan(at("keys"));
    expect(adapters.dashboards.after).toContain("reports");
    expect(adapters.serviceAccounts.after).toContain("roles");
  });
});

describe("webhooks (stage 1)", () => {
  it("lists by url, creates enabled and then pauses, patches by id, never sends a secret", async () => {
    const live = [
      {
        id: "w1",
        url: "https://a.example/h",
        events: ["z.*", "a.*"],
        description: null,
        enabled: true,
      },
    ];
    const { ctx, calls } = fake({ "GET webhooks": live, "POST webhooks": { id: "w2" } });
    const l = await adapters.webhooks.list(ctx, []);
    expect(l).toEqual([{ ...live[0], name: "https://a.example/h", events: ["a.*", "z.*"] }]);
    expect(adapters.webhooks.key(l[0] as Item)).toBe("https://a.example/h");
    // the same events in another order are no change
    const d = { name: "https://a.example/h", url: "https://a.example/h", events: ["a.*", "z.*"] };
    expect(plan({ webhooks: [d] }, { webhooks: l })).toEqual([]);

    calls.length = 0;
    await adapters.webhooks.create(ctx, {
      name: "x",
      url: "https://b.example/h",
      events: ["config.*"],
      enabled: false,
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST webhooks",
      "PATCH webhooks/w2",
    ]);
    expect(calls[0]?.body).toEqual({
      orgId: ORG,
      url: "https://b.example/h",
      events: ["config.*"],
    });
    expect(calls[1]?.body).toEqual({ enabled: false });
    await adapters.webhooks.update(ctx, { ...d, events: ["b.*"] }, l[0] as Item);
    expect(last(calls)).toMatchObject({
      method: "PATCH",
      path: "webhooks/w1",
      body: { events: ["b.*"] },
    });
    await adapters.webhooks.remove?.(ctx, l[0] as Item);
    expect(last(calls)).toMatchObject({ method: "DELETE", path: "webhooks/w1" });
  });
});

describe("monitors, reports and dashboards (stage 1)", () => {
  it("monitors send the property as propertyId only", async () => {
    const { ctx, calls } = fake();
    await adapters.monitors.create(ctx, {
      name: "m",
      property: "web",
      propertyId: P,
      event: "buy",
      channels: [],
    } as Item);
    expect(last(calls)?.body).toEqual({
      name: "m",
      propertyId: P,
      event: "buy",
      channels: [],
      orgId: ORG,
    });
  });

  it("reports create, patch and delete by id", async () => {
    const { ctx, calls } = fake({
      "GET analytics/reports": [{ id: "r1", name: "sales", description: "" }],
    });
    await adapters.reports.create(ctx, { name: "sales", definition: { a: 1 } });
    expect(last(calls)).toMatchObject({ method: "POST", path: "analytics/reports" });
    await adapters.reports.update(
      ctx,
      { name: "sales", description: "d" },
      { name: "sales", id: "r1" },
    );
    expect(last(calls)).toMatchObject({
      method: "PATCH",
      path: "analytics/reports/r1",
      body: { name: "sales", description: "d", orgId: ORG },
    });
    await adapters.reports.remove?.(ctx, { name: "sales", id: "r1" });
    expect(last(calls)).toMatchObject({ method: "DELETE", path: "analytics/reports/r1" });
  });

  it("dashboards name their reports, resolved to ids in the file's order", async () => {
    const reports = [
      { id: "r1", name: "sales" },
      { id: "r2", name: "churn" },
    ];
    const { ctx, calls } = fake({
      "GET analytics/reports": reports,
      "GET analytics/dashboards": [
        { id: "d1", name: "board", description: "", reportIds: ["r2", "r1"] },
      ],
    });
    const live = await adapters.dashboards.list(ctx, []);
    expect(live[0]?.reports).toEqual(["churn", "sales"]);
    await adapters.dashboards.create(ctx, { name: "board", reports: ["sales", "churn"] });
    expect(last(calls)).toMatchObject({
      method: "POST",
      path: "analytics/dashboards",
      body: { name: "board", reportIds: ["r1", "r2"], orgId: ORG },
    });
    await expect(
      adapters.dashboards.create(ctx, { name: "board", reports: ["nope"] }),
    ).rejects.toThrow(/no report named "nope"/);
  });
});

describe("roles and serviceAccounts (stage 1)", () => {
  it("roles list the custom ones by bare name, replace with POST and delete by name", async () => {
    const { ctx, calls } = fake({
      "GET roles": {
        roles: [
          { name: "owner", builtIn: true, permissions: ["*"] },
          {
            name: "custom:auditor",
            builtIn: false,
            description: "",
            permissions: ["data.read", "audit.read"],
          },
        ],
      },
    });
    const live = await adapters.roles.list(ctx, []);
    expect(live.map((r) => r.name)).toEqual(["auditor"]);
    expect(live[0]?.permissions).toEqual(["audit.read", "data.read"]);
    // permission order is no change
    expect(
      plan(
        { roles: [{ name: "auditor", permissions: ["data.read", "audit.read"] }] },
        { roles: live },
      ),
    ).toEqual([]);
    await adapters.roles.update(
      ctx,
      { name: "auditor", permissions: ["data.read"] },
      live[0] as Item,
    );
    expect(last(calls)).toMatchObject({
      method: "POST",
      path: "roles",
      body: { orgId: ORG, name: "auditor", permissions: ["data.read"] },
    });
    await adapters.roles.remove?.(ctx, live[0] as Item);
    expect(last(calls)).toMatchObject({ method: "DELETE", path: "roles/auditor" });
  });

  it("serviceAccounts create without a token and change the role with PATCH", async () => {
    const { ctx, calls } = fake({
      "GET service-accounts": [{ id: "s1", name: "ci", role: "viewer", propertyId: null }],
    });
    await adapters.serviceAccounts.create(ctx, {
      name: "ci",
      role: "custom:release",
      property: "web",
      propertyId: P,
    });
    expect(last(calls)).toMatchObject({ method: "POST", path: "service-accounts" });
    const body = last(calls)?.body as Record<string, unknown>;
    expect(body).toEqual({ orgId: ORG, role: "custom:release", propertyId: P, name: "ci" });
    expect(body).not.toHaveProperty("tokenDays");
    const live = await adapters.serviceAccounts.list(ctx, []);
    await adapters.serviceAccounts.update(ctx, { name: "ci", role: "editor" }, live[0] as Item);
    // the account is kept: PATCH, not delete and create, and only what the file states
    expect(last(calls)).toMatchObject({
      method: "PATCH",
      path: "service-accounts/s1",
      body: { orgId: ORG, role: "editor" },
    });
    expect(last(calls)?.body).not.toHaveProperty("propertyId");
  });

  it("an approval for a service account change also covers its users gate", () => {
    const s = summarize([
      {
        op: "create",
        kind: "serviceAccounts",
        name: "ci",
        desired: { name: "ci", role: "viewer" },
      },
    ]);
    expect(s.map((x) => `${x.kind}/${x.name}`)).toEqual([
      "serviceAccounts/ci",
      "users/service-account:ci",
    ]);
  });
});

describe("retention (existing) keeps its scope key and takes labels", () => {
  it("is in the labels table", () => {
    expect(adapter("retention").metaKind).toBe("retention-policies");
  });
});

describe("hostnames, alertChannels, lookalike, mappings, aspectOverrides (stage 2)", () => {
  it("hostnames compare property and region, and a change is a delete and a create", async () => {
    const row = { hostname: "data.example.com", propertyId: P, region: "us", status: "active" };
    const { ctx, calls } = fake({ "GET hostnames": { hostnames: [row] } });
    const live = await adapters.hostnames.list(ctx, []);
    expect(live[0]?.name).toBe("data.example.com");
    // status is the provider's: not compared
    expect(
      plan(
        { hostnames: [{ name: "data.example.com", propertyId: P, region: "us" }] },
        { hostnames: live },
      ),
    ).toEqual([]);
    const ch = plan(
      { hostnames: [{ name: "data.example.com", propertyId: P, region: "eu" }] },
      { hostnames: live },
    );
    expect(ch[0]?.fields).toEqual({ region: ["us", "eu"] });
    calls.length = 0;
    await adapters.hostnames.update(
      ctx,
      { name: "data.example.com", propertyId: P, region: "eu" },
      live[0] as Item,
    );
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "DELETE hostnames/data.example.com",
      "POST hostnames",
    ]);
    expect(last(calls)?.body).toEqual({
      hostname: "data.example.com",
      propertyId: P,
      region: "eu",
    });
  });

  it("alertChannels are named by label or by a hash of the target, never the target", async () => {
    const { ctx, calls } = fake({
      "GET observability/channels": [
        { id: "c1", kind: "email", target: "ops@example.com", name: "ops" },
        { id: "c2", kind: "webhook", target: "https://hooks.example/secret-token" },
      ],
      "POST observability/channels": { id: "c3" },
    });
    const live = await adapters.alertChannels.list(ctx, []);
    expect(live[0]?.name).toBe("ops");
    expect(live[1]?.name).toMatch(/^webhook:[0-9a-f]{8}$/);
    expect(live[1]?.name).not.toContain("secret-token");
    // the target is write-only: never compared
    expect(
      plan(
        { alertChannels: [{ name: "ops", kind: "email", target: "other@example.com" }] },
        { alertChannels: live },
      ),
    ).toEqual([]);
    calls.length = 0;
    await adapters.alertChannels.create(ctx, {
      name: "pager",
      kind: "webhook",
      target: "https://x.example/t",
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST observability/channels",
      "PATCH labels/alert-channels/c3",
    ]);
    expect(last(calls)?.body).toEqual({ name: "pager" });
  });

  it("lookalike sends the whole document: live fields, then the file's", async () => {
    const cfg = {
      k: 100,
      horizonDays: 90,
      outcomes: ["purchase"],
      networkOptIn: false,
      blockWeights: { a: 1, b: 2 },
      dpEpsilon: null,
      pendingRebuild: false,
    };
    const { ctx, calls } = fake({ "GET lookalike/config": cfg });
    const live = await adapters.lookalike.list(ctx, [{ name: "default", blockWeights: { a: 5 } }]);
    // only the blocks the file names are compared
    expect(live[0]?.blockWeights).toEqual({ a: 1 });
    await adapters.lookalike.update(
      ctx,
      { name: "default", k: 200, blockWeights: { a: 5 } },
      live[0] as Item,
    );
    expect(last(calls)).toMatchObject({ method: "PUT", path: "lookalike/config" });
    // the org rides in the query: the API's body is closed and refuses an orgId in it
    expect(last(calls)?.body).toEqual({
      k: 200,
      horizonDays: 90,
      outcomes: ["purchase"],
      networkOptIn: false,
      blockWeights: { a: 5, b: 2 },
      dpEpsilon: null,
    });
  });

  it("lookalikeSeeds resolve an audience by name and slug the id", async () => {
    const { ctx, calls } = fake({
      "GET audiences": [{ id: "a1", name: "vips" }],
      "GET lookalike/seeds": [
        { id: "best_customers", name: "Best customers", builtIn: true },
        { id: "vips_seed", name: "VIPs", source: "audience", ref: "a1", builtIn: false },
      ],
    });
    const live = await adapters.lookalikeSeeds.list(ctx, []);
    expect(live.map((s) => s.id)).toEqual(["vips_seed"]);
    expect(live[0]?.audience).toBe("vips");
    expect(adapters.lookalikeSeeds.key({ name: "VIPs seed!" })).toBe("vips_seed");
    await adapters.lookalikeSeeds.create(ctx, { name: "VIPs", audience: "vips", id: "vips_seed" });
    expect(last(calls)).toMatchObject({
      method: "POST",
      path: "lookalike/seeds",
      body: { id: "vips_seed", name: "VIPs", source: "audience", ref: "a1" },
    });
    await adapters.lookalikeSeeds.remove?.(ctx, live[0] as Item);
    expect(last(calls)).toMatchObject({ method: "DELETE", path: "lookalike/seeds/vips_seed" });
  });

  it("mappings list once per event, keep the plain ones, and delete by event and path", async () => {
    const { ctx, calls } = fake({
      "GET mappings?event=product_viewed": [
        {
          id: "m1",
          eventName: "product_viewed",
          sourcePath: "/category",
          taxonomyNodeId: "n1",
          weight: 1,
          match: null,
        },
        {
          id: "m2",
          eventName: "product_viewed",
          sourcePath: "/brand",
          taxonomyNodeId: "n2",
          weight: 1,
          match: { equals: "x" },
        },
      ],
    });
    const d = [
      { name: "a", eventName: "product_viewed", sourcePath: "/category", taxonomyNodeId: "n1" },
      { name: "b", eventName: "product_viewed", sourcePath: "/size", taxonomyNodeId: "n3" },
    ] as Item[];
    const live = await adapters.mappings.list(ctx, d);
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
    expect(live.map((m) => m.name)).toEqual(["product_viewed:/category"]);
    // a missing weight is the API's 1
    const ch = plan(
      { mappings: d.map((m) => ({ ...m, name: adapters.mappings.key(m) })) },
      { mappings: live },
      true,
    );
    expect(ch.map((c) => `${c.op} ${c.name}`)).toEqual(["create product_viewed:/size"]);
    await adapters.mappings.create(ctx, d[1] as Item);
    expect(last(calls)).toMatchObject({
      method: "PUT",
      path: "mappings",
      body: { eventName: "product_viewed", sourcePath: "/size", taxonomyNodeId: "n3", weight: 1 },
    });
    await adapters.mappings.remove?.(ctx, live[0] as Item);
    expect(last(calls)).toMatchObject({
      method: "DELETE",
      path: "mappings?event=product_viewed&sourcePath=%2Fcategory",
    });
  });

  it("aspectOverrides list the aspects that have one and replace it with PUT", async () => {
    const { ctx, calls } = fake({
      "GET aspects?overridden=true&limit=200": {
        items: [
          {
            key: "demographics.age_band",
            override: { disabled: true, label: null, updatedAt: "x" },
          },
          { key: "x.y", override: null },
        ],
      },
    });
    const live = await adapters.aspectOverrides.list(ctx, []);
    expect(live).toEqual([{ name: "demographics.age_band", disabled: true }]);
    await adapters.aspectOverrides.update(
      ctx,
      { name: "demographics.age_band", explicitConsent: true },
      live[0] as Item,
    );
    expect(last(calls)).toMatchObject({
      method: "PUT",
      path: "aspects/demographics.age_band/override",
      body: { explicitConsent: true },
    });
    await adapters.aspectOverrides.remove?.(ctx, live[0] as Item);
    expect(last(calls)).toMatchObject({
      method: "DELETE",
      path: "aspects/demographics.age_band/override",
    });
  });
});

describe("journeySettings, networkControls, labels (stage 3)", () => {
  it("journeySettings read the cap as perSecs and keep a cap the file does not name", async () => {
    const { ctx, calls } = fake({
      "GET journeys/settings": {
        frequencyCap: { max: 3, per_secs: 86400, perSecs: 86400 },
        journeyEvents: true,
      },
    });
    const live = await adapters.journeySettings.list(ctx, []);
    expect(live[0]).toMatchObject({
      frequencyCap: { max: 3, perSecs: 86400 },
      journeyEvents: true,
    });
    expect(
      plan(
        { journeySettings: [{ name: "default", frequencyCap: { max: 3, per_secs: 86400 } }] },
        { journeySettings: live },
      ),
    ).toEqual([]);
    await adapters.journeySettings.update(
      ctx,
      { name: "default", journeyEvents: false },
      live[0] as Item,
    );
    expect(last(calls)).toMatchObject({
      method: "PUT",
      path: "journeys/settings",
      body: { orgId: ORG, frequencyCap: { max: 3, perSecs: 86400 }, journeyEvents: false },
    });
    await adapters.journeySettings.update(
      ctx,
      { name: "default", frequencyCap: null },
      live[0] as Item,
    );
    expect(last(calls)?.body).toMatchObject({ frequencyCap: null });
  });

  it("labels and description go through PATCH /labels after the kind's own write", async () => {
    const answers = {
      "GET audiences": [{ id: "a1", name: "vips", definition: {} }],
      "GET labels/audiences/a1": { labels: { team: "growth" }, description: null },
    };
    const calls: { method: string; path: string; body?: unknown }[] = [];
    const api: Api = {
      base: "http://x",
      org: ORG,
      http: async (url, init) => {
        const path = url.replace("http://x/api/v1/", "").replace(/[?&]org(Id)?=[^&]*/g, "");
        calls.push({
          method: init?.method ?? "GET",
          path,
          body: init?.body ? JSON.parse(init.body) : undefined,
        });
        const a = answers[`${init?.method ?? "GET"} ${path}` as keyof typeof answers];
        return { ok: true, status: 200, json: async () => a ?? null };
      },
    };
    const desired = {
      audiences: [{ name: "vips", definition: {}, labels: { team: "sales" }, description: "d" }],
    };
    const live = await fetchLive(api, ["audiences"], desired as never);
    // the live labels are read so the plan can compare them
    expect(live.audiences?.[0]).toMatchObject({ labels: { team: "growth" }, description: null });
    const changes = plan(desired as never, live);
    expect(Object.keys(changes[0]?.fields ?? {}).sort()).toEqual(["description", "labels"]);
    calls.length = 0;
    await applyChanges(api, changes);
    const methods = calls.map((c) => `${c.method} ${c.path}`);
    // the kind's own PUT carries neither field; the labels route does
    expect(methods).toContain("PUT audiences/a1");
    expect(methods).toContain("PATCH labels/audiences/a1");
    const own = calls.find((c) => c.path === "audiences/a1" && c.method === "PUT");
    expect(own?.body).not.toHaveProperty("labels");
    expect(own?.body).not.toHaveProperty("description");
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
      labels: { team: "sales" },
      description: "d",
    });
  });

  it("a file may state labels on every kind with an API-11 resource", () => {
    for (const k of [
      "audiences",
      "flags",
      "destinations",
      "webhooks",
      "monitors",
      "reports",
      "hostnames",
      "alertChannels",
    ] as const)
      expect(adapter(k).metaKind, k).toBeTruthy();
    expect(
      configFromRaw({ audiences: [{ name: "a", labels: { x: "y" } }] }).audiences?.[0]?.labels,
    ).toEqual({ x: "y" });
  });
});

describe("keys (stage 3): metadata, rotation policy and never a secret", () => {
  const now = Date.parse("2026-12-19T00:00:00Z");
  const day = 86_400_000;
  const live = [
    {
      id: "k-old",
      name: "ci",
      propertyId: P,
      scopes: ["ingest"],
      allowedIps: [],
      createdAt: new Date(now - 2 * day).toISOString(),
    },
    {
      id: "k-gone",
      name: "ci",
      revokedAt: "x",
      createdAt: new Date(now - 200 * day).toISOString(),
    },
    { id: "k-none", name: null, createdAt: "x" },
  ];

  it("lists named, live keys and refuses to create one", async () => {
    const { ctx } = fake({ "GET keys": live });
    const l = await adapters.keys.list(ctx, []);
    expect(l.map((k) => k.id)).toEqual(["k-old"]);
    await expect(adapters.keys.create(ctx, { name: "new" })).rejects.toThrow(
      'keys/new: create it with "bivrotha keys issue" (the secret is shown once); the file manages metadata only',
    );
  });

  it("updates metadata by id and never sends the rotation policy", async () => {
    const { ctx, calls } = fake({ "GET keys": live });
    const [l] = await adapters.keys.list(ctx, []);
    await adapters.keys.update(
      ctx,
      {
        name: "ci",
        description: "CI",
        labels: { team: "ops" },
        rotateEveryDays: 30,
        rotateOverlapHours: 1,
        propertyId: P,
      },
      l as Item,
    );
    expect(last(calls)).toMatchObject({
      method: "PATCH",
      path: "keys/k-old",
      body: { description: "CI", labels: { team: "ops" } },
    });
    expect(last(calls)?.body).not.toHaveProperty("rotateEveryDays");
    await expect(
      adapters.keys.update(
        ctx,
        { name: "ci", propertyId: "33333333-3333-3333-3333-333333333333" },
        l as Item,
      ),
    ).rejects.toThrow(/cannot move to another property/);
    // the policy is not a diff
    expect(plan({ keys: [{ name: "ci", rotateEveryDays: 1 }] }, { keys: [l as Item] })).toEqual([]);
  });

  it("plan says rotation is due once the key is older than rotateEveryDays", () => {
    const desired = [{ name: "ci", rotateEveryDays: 1 } as Item];
    const due = dueRotations(desired, [live[0] as Item], now);
    expect(due).toEqual([{ name: "ci", id: "k-old", ageDays: 2, everyDays: 1, overlapHours: 24 }]);
    expect(formatDue(due)).toBe("! keys/ci rotation due (age 2d > 1d)");
    expect(
      dueRotations([{ name: "ci", rotateEveryDays: 3 } as Item], [live[0] as Item], now),
    ).toEqual([]);
    expect(dueRotations([{ name: "ci" } as Item], [live[0] as Item], now)).toEqual([]);
  });

  it("--rotate-due writes NAME=secret to a 0600 file and returns no secret", async () => {
    const api: Api = {
      base: "http://x",
      http: async (url, init) => {
        expect(init?.method).toBe("POST");
        expect(url).toContain("/api/v1/keys/k-old/rotate?overlapHours=6");
        return {
          ok: true,
          status: 201,
          json: async () => ({ id: "k-new", secret: "bvk_secret_value" }),
        };
      },
    };
    const dir = mkdtempSync(join(tmpdir(), "dx67-"));
    const file = join(dir, "secrets.env");
    const done = await rotateDue(
      api,
      [{ name: "ci-deploy", id: "k-old", ageDays: 2, everyDays: 1, overlapHours: 6 }],
      { file },
    );
    expect(done).toEqual([{ name: "ci-deploy", from: "k-old", to: "k-new" }]);
    expect(JSON.stringify(done)).not.toContain("bvk_secret_value");
    expect(readFileSync(file, "utf8")).toBe("CI_DEPLOY=bvk_secret_value\n");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(secretName("ci-deploy")).toBe("CI_DEPLOY");
  });
});

describe("export of the new kinds", () => {
  it("keeps only what the schema lists, turns an alert target into a reference, keeps propertyId", () => {
    const { config, secrets } = toConfig({
      webhooks: [
        {
          name: "https://a.example/h",
          id: "w1",
          url: "https://a.example/h",
          events: ["*"],
          lastStatus: 200,
          failures: 0,
        },
      ],
      alertChannels: [
        { name: "ops", id: "c1", kind: "webhook", target: "https://hooks.example/token" },
      ],
      keys: [
        {
          name: "ci",
          id: "k",
          propertyId: P,
          scopes: ["ingest"],
          prefix: "bvk_abc",
          createdAt: "x",
        },
      ],
      journeySettings: [
        { name: "default", frequencyCap: { max: 3, perSecs: 60 }, journeyEvents: true },
      ],
    });
    expect(config.webhooks).toEqual([
      { name: "https://a.example/h", url: "https://a.example/h", events: ["*"] },
    ]);
    expect(config.alertChannels).toEqual([
      { name: "ops", kind: "webhook", target: `\${env:ALERTCHANNELS_OPS_TARGET}` },
    ]);
    expect(secrets).toEqual(["ALERTCHANNELS_OPS_TARGET"]);
    expect(JSON.stringify(config)).not.toContain("token");
    expect(config.keys).toEqual([{ name: "ci", propertyId: P, scopes: ["ingest"] }]);
    // a singleton is one map
    expect(config.journeySettings).toEqual({
      frequencyCap: { max: 3, perSecs: 60 },
      journeyEvents: true,
    });
  });
});
