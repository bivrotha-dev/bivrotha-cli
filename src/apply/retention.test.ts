import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runConfig } from "./command.ts";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { configFromRaw, plan } from "./plan.ts";

const P = "11111111-1111-1111-1111-111111111111";

/** A management API with the retention routes: GET, PUT (with ?dryRun=1) and DELETE. */
function fakeApi(o: { maxDays?: number; policies?: Record<string, unknown>[] } = {}) {
  const policies = o.policies ?? [];
  const log: string[] = [];
  const http = async (url: string, i?: { method?: string; body?: string }) => {
    const [path = "", qs = ""] = (url.split("/api/v1/")[1] ?? "").split("?");
    const m = i?.method ?? "GET";
    const body = i?.body ? JSON.parse(i.body) : undefined;
    const dry = qs.split("&").includes("dryRun=1");
    log.push(`${m} ${path}${dry ? "?dryRun=1" : ""}`);
    const ok = (v: unknown, status = 200) => ({ ok: true, status, json: async () => v });
    if (path === "properties") return ok([{ id: P, name: "web" }]);
    if (path === "retention" && m === "GET")
      return ok({ policies, ...(o.maxDays ? { maxDays: o.maxDays } : {}) });
    if (path === "retention" && m === "PUT" && dry)
      return ok({
        dryRun: true,
        policy: body.policy,
        wouldDelete: { events: 1200, oldestOccurredAt: null, byEventName: [] },
        alreadyOverdue: 30,
      });
    if (path === "retention" && m === "PUT") {
      policies.push({ id: `r${policies.length}`, ...body.policy });
      return ok(body.policy);
    }
    if (path === "retention" && m === "DELETE") return ok(null, 204);
    return { ok: false, status: 404, json: async () => ({ error: "route_not_found" }) };
  };
  return { http, log, policies };
}

const ctxOf = (answers: Record<string, unknown>) => {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    org: "o1",
    props: new Map([["web", P]]),
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      return answers[`${method} ${path}`] ?? null;
    },
  };
  return { ctx, calls };
};

const file = (yaml: string) => {
  const f = join(mkdtempSync(join(tmpdir(), "bv-ret-")), "c.yaml");
  writeFileSync(f, yaml);
  return f;
};
const io = () => {
  const out: string[] = [];
  return {
    out,
    io: { out: (s: string) => void out.push(s), err: (s: string) => void out.push(s) },
  };
};
const ARGS = ["--api", "http://x", "--org", "o1"];
const YAML = "retention:\n  - property: web\n    region: eu\n    days: 30\n";

afterEach(() => vi.unstubAllGlobals());

describe("retention config kind (CS-54, CS-Q10)", () => {
  it("identifies a policy by its scope and compares only days", async () => {
    const live = { id: "r1", eventName: null, purpose: "analytics", propertyId: P, region: "EU" };
    const { ctx, calls } = ctxOf({
      "GET retention": { policies: [{ ...live, days: 90, effectiveDays: 90 }], maxDays: 395 },
    });
    const desired = configFromRaw({
      retention: [{ purpose: "PURPOSE_ANALYTICS", propertyId: P, region: "eu", days: 30 }],
    });
    const d = desired.retention?.[0] as Item;
    expect(d.name).toBe(`*/analytics/${P}/EU`);
    const have = await adapters.retention.list(ctx, [d]);
    const changes = plan(desired, { retention: have });
    expect(changes).toMatchObject([
      { op: "update", kind: "retention", fields: { days: [90, 30] } },
    ]);
    await adapters.retention.update(ctx, d);
    expect(calls.at(-1)).toEqual({
      method: "PUT",
      path: "retention",
      body: {
        orgId: "o1",
        policy: { eventName: null, purpose: "analytics", propertyId: P, region: "EU", days: 30 },
      },
    });
    await adapters.retention.remove(ctx, have[0] as Item);
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: "retention?id=r1" });
    // The same file again: nothing to do.
    const same = { ...live, days: 30 };
    expect(plan(desired, { retention: [{ ...same, name: "x" }] })).toEqual([]);
  });

  it("refuses bad items when the file is read", () => {
    const bad = (item: Record<string, unknown>) => () => configFromRaw({ retention: [item] });
    expect(bad({ days: 30 })).toThrow(/eventName, purpose, property or region/);
    expect(bad({ eventName: "a", days: 0 })).toThrow(/whole number/);
    expect(bad({ eventName: "a", days: "30" })).toThrow(/whole number/);
    expect(bad({ purpose: "ads", days: 30 })).toThrow(/purpose must be one of/);
    expect(bad({ region: "*", days: 30 })).toThrow(/region must be/);
    expect(bad({ region: "Europe", days: 30 })).toThrow(/region must be/);
  });

  it("refuses days above the server's ceiling at plan time, like the API", async () => {
    const { ctx } = ctxOf({ "GET retention": { policies: [], maxDays: 395 } });
    const d = { name: "purchase/*/*/*", eventName: "purchase", days: 540 } as Item;
    await expect(adapters.retention.list(ctx, [d])).rejects.toThrow(
      /days_exceeds_event_ceiling: days 540 is above the maximum 395/,
    );
    const ok = ctxOf({ "GET retention": { policies: [], maxDays: 395 } });
    await expect(adapters.retention.list(ok.ctx, [{ ...d, days: 395 }])).resolves.toEqual([]);
  });

  it("plan prints what each changed policy would delete", async () => {
    const f = fakeApi({ maxDays: 395 });
    vi.stubGlobal("fetch", f.http);
    const o = io();
    expect(await runConfig("plan", [file(YAML), ...ARGS], o.io)).toBe(0);
    const text = o.out.join("");
    expect(text).toContain(`+ retention/*/*/web/EU (create)`);
    expect(text).toContain(
      `retention/*/*/web/EU: would delete 1200 stored event(s) on the next run (30 more already due)`,
    );
    expect(f.log).toContain("PUT retention?dryRun=1");
    expect(f.log).not.toContain("PUT retention");
    expect(f.policies).toEqual([]);
  });

  it("apply --dry-run prints the same and writes nothing; apply writes", async () => {
    const f = fakeApi({ maxDays: 395 });
    vi.stubGlobal("fetch", f.http);
    const o = io();
    expect(await runConfig("apply", [file(YAML), ...ARGS, "--dry-run"], o.io)).toBe(0);
    expect(o.out.join("")).toContain("would delete 1200 stored event(s)");
    expect(f.policies).toEqual([]);
    expect(await runConfig("apply", [file(YAML), ...ARGS, "--yes"], o.io)).toBe(0);
    expect(f.policies).toEqual([
      { id: "r0", eventName: null, purpose: null, propertyId: P, region: "EU", days: 30 },
    ]);
  });

  it("asks no preview of a server without the ceiling: it would store the policy", async () => {
    const f = fakeApi();
    vi.stubGlobal("fetch", f.http);
    const o = io();
    expect(await runConfig("plan", [file(YAML), ...ARGS], o.io)).toBe(0);
    expect(o.out.join("")).not.toContain("would delete");
    expect(f.log.filter((l) => l.startsWith("PUT"))).toEqual([]);
  });
});

describe("storeRetention config kind (CS-52)", () => {
  const rows = [
    { store: "delivery_logs", configurable: true, minDays: 1, maxDays: 90, days: 14 },
    { store: "traits", configurable: true, minDays: 30, maxDays: 3650, days: null },
    { store: "audit_log", configurable: false, minDays: 2555, maxDays: 2555, days: null },
  ];

  it("identifies a store by its name and compares only days", async () => {
    const { ctx, calls } = ctxOf({ "GET retention/stores": { stores: rows } });
    const desired = configFromRaw({
      storeRetention: [{ store: "delivery_logs", days: 30 }],
    });
    const d = desired.storeRetention?.[0] as Item;
    expect(d.name).toBe("delivery_logs");
    // only a store the org has set is live: traits has no setting, audit_log cannot be set
    const have = await adapters.storeRetention.list(ctx, [d]);
    expect(have.map((h) => h.name)).toEqual(["delivery_logs"]);
    expect(plan(desired, { storeRetention: have })).toMatchObject([
      { op: "update", kind: "storeRetention", fields: { days: [14, 30] } },
    ]);
    await adapters.storeRetention.update(ctx, d);
    expect(calls.at(-1)).toEqual({
      method: "PUT",
      path: "retention/stores",
      body: { orgId: "o1", store: "delivery_logs", days: 30 },
    });
    // --prune resets a store that is set but no longer in the file
    await adapters.storeRetention.remove(ctx, have[0] as Item);
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "retention/stores",
      body: { store: "delivery_logs", days: null },
    });
    // the same file again: nothing to do
    expect(
      plan(configFromRaw({ storeRetention: [{ store: "delivery_logs", days: 14 }] }), {
        storeRetention: have,
      }),
    ).toEqual([]);
  });

  it("refuses bad items when the file is read, and days outside the range at plan time", async () => {
    const bad = (item: Record<string, unknown>) => () => configFromRaw({ storeRetention: [item] });
    expect(bad({ store: "audit_log", days: 30 })).toThrow(/store must be one of/);
    expect(bad({ store: "traits", days: -1 })).toThrow(/whole number/);
    expect(bad({ store: "traits", days: "30" })).toThrow(/whole number/);
    const { ctx } = ctxOf({ "GET retention/stores": { stores: rows } });
    const d = { name: "delivery_logs", store: "delivery_logs", days: 120 } as Item;
    await expect(adapters.storeRetention.list(ctx, [d])).rejects.toThrow(
      /days_out_of_range: delivery_logs takes 1 to 90 days/,
    );
  });
});
