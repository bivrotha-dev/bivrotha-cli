import { describe, expect, it } from "vitest";
import { applyChanges, flagBody, planAgainstLive } from "./apply/client.ts";
import { formatPlan, parseConfig } from "./apply/plan.ts";
import { runFlags } from "./flags.ts";

const P = "11111111-1111-4111-8111-111111111111";

/** Fake management API for flags and experiments; records every call. */
function fake(flags: Record<string, unknown>[] = []) {
  const log: { method: string; path: string; headers: Record<string, string>; body?: unknown }[] =
    [];
  const http = async (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ) => {
    const path = url.split("/api/v1/")[1] ?? "";
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body) : undefined;
    log.push({ method, path, headers: init?.headers ?? {}, body });
    let out: unknown = { ok: true };
    if (method === "GET" && path.startsWith("flags?")) out = flags;
    const one = method === "GET" && /^flags\/([^/?]+)\?/.exec(path);
    if (one) {
      const hit = flags.find((f) => f.key === decodeURIComponent(one[1] ?? ""));
      if (!hit) return { ok: false, status: 404, json: async () => ({ error: "not_found" }) };
      out = hit;
    }
    if (method === "GET" && path.startsWith("experiments/e1/results"))
      out = {
        decision: "ship_winner",
        winner: "b",
        progress: 1,
        sampleSizePerVariant: 100,
        variants: [
          { variant: "control", exposed: 100, converted: 10, rate: 0.1, lift: null, pValue: null },
          {
            variant: "b",
            exposed: 100,
            converted: 20,
            rate: 0.2,
            lift: 1,
            pValue: 0.01,
            significant: true,
          },
        ],
        guardrails: [],
      };
    return { ok: true, status: 200, json: async () => out };
  };
  return { api: { base: "https://app", token: "t", org: "o1", http }, log };
}

const yaml = `
flags:
  - propertyId: "${P}"
    key: new_nav
    enabled: true
    default_variant: "off"
    type: boolean
    variants:
      - key: "off"
        weight: 1
        value: false
      - key: "on"
        weight: 1
        value: true
    rules:
      - conditions:
          - attr: trait.plan
            op: in
            value: [pro, team]
        variant: "on"
    start_at: "2026-12-17T10:00:00Z"
`;

describe("flags in config as code", () => {
  it("names flags by property and key and rejects a mismatched name", () => {
    const cfg = parseConfig(yaml);
    expect(cfg.flags?.[0]?.name).toBe("new_nav");
    expect(() => parseConfig(`flags:\n  - key: x\n`)).toThrow(/propertyId and key/);
    expect(() =>
      parseConfig(`flags:\n  - propertyId: "${P}"\n    key: x\n    name: other\n`),
    ).toThrow(/name must be/);
  });

  it("plans a create, then sees no drift once live matches (times compared as instants)", async () => {
    const cfg = parseConfig(yaml);
    const empty = fake();
    const changes = await planAgainstLive(empty.api, cfg, false);
    expect(changes.map((c) => `${c.op} ${c.name}`)).toEqual(["create new_nav"]);
    await applyChanges({ ...empty.api, confirmProd: true }, changes);
    const put = empty.log.find((l) => l.method === "PUT");
    expect(put?.path).toMatch(new RegExp(`^flags\\/new_nav\\?propertyId=${P}&org=o1&orgId=o1$`));
    expect(put?.headers["x-confirm-environment"]).toBe("prod");
    expect(put?.body).toMatchObject({ key: "new_nav", audience: null, rollout_pct: 100 });
    expect(put?.body).not.toHaveProperty("propertyId");

    const live = { ...flagBody(cfg.flags?.[0] as never), start_at: "2026-12-17T10:00:00.000Z" };
    const same = fake([live]);
    expect(formatPlan(await planAgainstLive(same.api, cfg, false))).toMatch(/No changes/);
    const drift = fake([
      { ...live, enabled: false },
      { ...live, key: "old" },
    ]);
    const c2 = await planAgainstLive(drift.api, cfg, true);
    expect(c2.map((c) => `${c.op} ${c.name}`)).toEqual(["update new_nav", "delete old"]);
    await applyChanges(drift.api, c2);
    expect(drift.log.at(-1)).toMatchObject({ method: "DELETE" });
    expect(drift.log.at(-1)?.path).toContain("flags/old?");
  });
});

describe("bivrotha flags / experiments", () => {
  const io = () => {
    const out: string[] = [];
    return { out, io: { out: (s: string) => void out.push(s) } };
  };
  it("lists, gets and kills flags", async () => {
    const f = fake([
      {
        key: "new_nav",
        enabled: true,
        type: "boolean",
        purpose: "necessary",
        rules: [{}],
        rolloutPct: 50,
        variants: [{ key: "on", weight: 1 }],
      },
    ]);
    const o = io();
    expect(await runFlags("flags", ["list", "--property", P], o.io, f.api)).toBe(0);
    expect(o.out.join("")).toContain(
      "new_nav\ton\tnecessary\tboolean\t1 rules\t50%\tunguarded\ton:1",
    );
    await runFlags("flags", ["get", "new_nav", "--property", P], o.io, f.api);
    expect(f.log.at(-1)?.path).toBe(`flags/new_nav?propertyId=${P}&org=o1&orgId=o1`);
    const y = io();
    await runFlags("flags", ["list", "--property", P, "-o", "yaml"], y.io, f.api);
    expect(y.out.join("")).toContain("key: new_nav");
    await expect(runFlags("flags", ["get", "zzz", "--property", P], o.io, f.api)).rejects.toThrow(
      /not_found|404/,
    );
    await runFlags(
      "flags",
      ["kill", "--confirm-prod", "new_nav", "--property", P, "--reason", "errors spiking"],
      o.io,
      f.api,
    );
    const kill = f.log.at(-1);
    expect(kill?.path).toMatch(/^flags\/new_nav\/kill\?propertyId=/);
    expect(kill?.body).toEqual({ reason: "errors spiking" });
    expect(kill?.headers["x-confirm-environment"]).toBe("prod");
    await expect(runFlags("flags", ["kill", "new_nav"], o.io, f.api)).rejects.toThrow(/usage/);
  });
  it("lists stale flags, reads history and stats and copies a flag (AJ-75)", async () => {
    const f = fake();
    const o = io();
    const Q = "22222222-2222-4222-8222-222222222222";
    const stale = ["list", "--stale", "--stale-days", "60", "--property", P];
    await runFlags("flags", stale, o.io, f.api);
    expect(f.log.at(-1)?.path).toBe(
      `flags?propertyId=${P}&stale=true&staleDays=60&org=o1&orgId=o1`,
    );
    await runFlags("flags", ["list", "--property", P], o.io, f.api);
    expect(f.log.at(-1)?.path).toBe(`flags?propertyId=${P}&org=o1&orgId=o1`);

    await runFlags(
      "flags",
      ["history", "new_nav", "--property", P, "--limit", "5", "--cursor", "abc"],
      o.io,
      f.api,
    );
    expect(f.log.at(-1)?.path).toBe(
      `flags/new_nav/history?propertyId=${P}&limit=5&cursor=abc&org=o1&orgId=o1`,
    );
    await runFlags("flags", ["stats", "new_nav", "--property", P, "--days", "7"], o.io, f.api);
    expect(f.log.at(-1)?.path).toBe(`flags/new_nav/stats?propertyId=${P}&days=7&org=o1&orgId=o1`);

    await runFlags(
      "flags",
      ["copy", "new_nav", "--property", P, "--to", Q, "--enable", "--overwrite", "--confirm-prod"],
      o.io,
      f.api,
    );
    const copy = f.log.at(-1);
    expect(copy?.method).toBe("POST");
    expect(copy?.path).toBe(`flags/new_nav/copy?propertyId=${P}&org=o1&orgId=o1`);
    expect(copy?.body).toEqual({ toPropertyId: Q, enabled: true, overwrite: true });
    expect(copy?.headers["x-confirm-environment"]).toBe("prod");
    await runFlags("flags", ["copy", "new_nav", "--property", P, "--to", Q], o.io, f.api);
    expect(f.log.at(-1)?.body).toEqual({ toPropertyId: Q, enabled: false, overwrite: false });
    expect(f.log.at(-1)?.headers["x-confirm-environment"]).toBeUndefined();
    const noTarget = runFlags("flags", ["copy", "new_nav", "--property", P], o.io, f.api);
    await expect(noTarget).rejects.toThrow(/usage/);
  });
  it("prints a readable readout and stops with a shipped variant", async () => {
    const f = fake();
    const o = io();
    await runFlags("experiments", ["results", "e1"], o.io, f.api);
    const text = o.out.join("");
    expect(text).toContain("decision: ship_winner (winner b)");
    expect(text).toContain("b\t100\t20\t20.00%\t100.00%\t0.0100\tyes");
    expect(text).not.toContain("sample ratio");
    await runFlags("experiments", ["stop", "e1", "--ship", "b"], o.io, f.api);
    expect(f.log.at(-1)).toMatchObject({ method: "POST", body: { ship: "b" } });
    expect(f.log.at(-1)?.path).toMatch(/^experiments\/e1\/stop/);
  });
  it("prints every metric, the interval, the sample ratio and the warnings (AJ-78 to AJ-81)", async () => {
    const f = fake();
    const get = f.api.http;
    f.api.http = async (url, init) => {
      if (url.includes("experiments/e1/results"))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            decision: "invalid",
            winner: null,
            progress: 0.5,
            sampleSizePerVariant: 100,
            analysis: "sequential",
            method: "msprt_normal_mixture",
            srm: {
              ok: false,
              pValue: 1e-9,
              expected: { control: 0.5, b: 0.5 },
              observed: { control: 0.6, b: 0.4 },
            },
            warnings: [
              {
                code: "flag_changed_while_running",
                fields: ["variants"],
                at: "2026-12-19T10:00:00Z",
              },
            ],
            variants: [
              {
                variant: "control",
                exposed: 600,
                converted: 60,
                rate: 0.1,
                lift: null,
                pValue: null,
                significant: false,
              },
              {
                variant: "b",
                exposed: 400,
                converted: 80,
                rate: 0.2,
                lift: 1,
                pValue: 0.02,
                significant: true,
                ci: { level: 0.95, diffLow: 0.01, diffHigh: 0.19, alwaysValid: true },
                metrics: [
                  {
                    key: "listings",
                    kind: "count",
                    n: 400,
                    mean: 3,
                    variance: 1,
                    lift: 0.5,
                    pValue: 0.02,
                    ciLow: 0.2,
                    ciHigh: 0.8,
                    note: "secondary metrics are not corrected for multiple comparisons",
                  },
                ],
              },
            ],
            guardrails: [
              { event: "refund", direction: "rise", variant: "b", change: 3, breached: true },
              { event: "refund", direction: "rise", variant: "c", change: null, breached: false },
            ],
          }),
        };
      return get(url, init);
    };
    const o = io();
    await runFlags("experiments", ["results", "e1"], o.io, f.api);
    const text = o.out.join("");
    expect(text).toContain("method: msprt_normal_mixture (sequential analysis)");
    expect(text).toContain("sample ratio: MISMATCH");
    expect(text).toContain("expected control 50.0%, b 50.0%; observed control 60.0%, b 40.0%");
    expect(text).toContain(
      "warning: flag_changed_while_running (variants) at 2026-12-19T10:00:00Z",
    );
    expect(text).toContain("interval b: 1.00% to 19.00% (95.0%, always valid)");
    expect(text).toContain(
      "metric b listings (count): n 400, mean 3.000, variance 1.000, lift 50.00%, p 0.0200, interval 0.200 to 0.800",
    );
    expect(text).toContain("guardrail refund (rise) in b: 300.00% BREACHED");
    expect(text).toContain("guardrail refund (rise) in c: from 0");
  });
});
