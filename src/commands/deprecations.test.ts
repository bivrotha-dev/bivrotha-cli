import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import { type Ctx, resolveCtx, type Secrets } from "../ctx.ts";
import { type DeprecationReport, daysOf, deprecationCheck } from "./deprecations.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};
const item = (key: string, daysLeft: number, count = 3) => ({
  kind: key.includes(" ") ? "route" : "parameter",
  key,
  count,
  lastSeenAt: "2026-12-19T10:00:00.000Z",
  lastActor: "u1",
  successor: key === "names" ? "keys" : "/api/v1/audiences",
  since: "2026-12-17",
  sunset: "2027-12-31",
  daysLeft,
});
const report = (
  items: DeprecationReport["items"],
  sdkVersions: DeprecationReport["sdkVersions"] = [],
) => ({ windowDays: 30, items, sdkVersions, clean: !items.length }) satisfies DeprecationReport;

const fetcher = (status: number, body: unknown) => {
  const urls: string[] = [];
  const f = (async (url: string) => {
    urls.push(url);
    const text = JSON.stringify(body);
    return {
      ok: status < 300,
      status,
      headers: { get: () => "application/json" },
      text: async () => text,
    };
  }) as unknown as typeof fetch;
  return { f, urls };
};
const ctx = (over: Partial<Ctx> = {}): Ctx => ({
  ...resolveCtx(parseArgs([]), {}, { profiles: {} }),
  token: "t",
  org: "o1",
  ...over,
});

describe("doctor: deprecations check (DX-54)", () => {
  it("passes when nothing deprecated is in use", async () => {
    const { f, urls } = fetcher(200, report([]));
    const c = await deprecationCheck(ctx(), f);
    expect(c).toMatchObject({ check: "deprecations", status: "pass" });
    expect(urls[0]).toContain("/api/v1/deprecations?org=o1&orgId=o1&days=30");
  });

  it("warns listing each key with its count, successor and sunset", async () => {
    const items = [item("GET /api/v1/segments", 300), item("names", 300, 12)];
    const { f } = fetcher(200, report(items));
    const c = await deprecationCheck(ctx(), f);
    expect(c.status).toBe("warn");
    expect(c.detail).toContain(
      "GET /api/v1/segments (3 calls; use /api/v1/audiences; sunset 2027-12-31, 300 days left)",
    );
    expect(c.detail).toContain("names (12 calls; use keys; sunset 2027-12-31");
  });

  it("fails when a sunset is under 30 days away, not at 30", async () => {
    const soon = await deprecationCheck(ctx(), fetcher(200, report([item("names", 29)])).f);
    expect(soon.status).toBe("fail");
    const edge = await deprecationCheck(ctx(), fetcher(200, report([item("names", 30)])).f);
    expect(edge.status).toBe("warn");
  });

  it("warns about an SDK version below the minimum", async () => {
    const r = report([], [{ sdk: "node", version: "0.1.0", status: "below_min_supported" }]);
    const c = await deprecationCheck(ctx(), fetcher(200, r).f);
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("node 0.1.0 is below the minimum supported version");
  });

  it("skips without a token or org, and on a server without the route", async () => {
    const { f } = fetcher(200, report([]));
    expect((await deprecationCheck(ctx({ token: undefined }), f)).status).toBe("skip");
    expect((await deprecationCheck(ctx({ org: undefined }), f)).status).toBe("skip");
    const missing = fetcher(404, { error: "not_found" }).f;
    expect((await deprecationCheck(ctx(), missing)).status).toBe("skip");
  });
});

describe("bivrotha deprecations", () => {
  const cli = (body: unknown) => {
    const { f, urls } = fetcher(200, body);
    const out: string[] = [];
    const bv = (argv: string[]) =>
      run(
        argv,
        { out: (s) => void out.push(s), err: () => {} },
        {
          env: {
            BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
            BIVROTHA_TOKEN: "t",
            BIVROTHA_ORG: "o1",
          },
          secrets,
          tty: false,
          fetch: f,
        },
      );
    return { bv, urls, out };
  };

  it("prints the report and passes --days", async () => {
    const c = cli(report([item("GET /api/v1/segments", 300)]));
    expect(await c.bv(["deprecations", "--days=7", "-o", "json"])).toBe(EXIT.OK);
    expect(c.urls[0]).toContain("days=7");
    expect(JSON.parse(c.out.join("")).items[0].key).toBe("GET /api/v1/segments");
  });

  it("takes --days N as two words too, and refuses a value out of range", () => {
    expect(daysOf(parseArgs(["deprecations", "--days", "7"]))).toBe(7);
    expect(daysOf(parseArgs(["deprecations", "--days=90"]))).toBe(90);
    expect(daysOf(parseArgs(["deprecations"]))).toBeUndefined();
    expect(() => daysOf(parseArgs(["deprecations", "--days=0"]))).toThrow(/1 to 90/);
    expect(() => daysOf(parseArgs(["deprecations", "--days=91"]))).toThrow(/1 to 90/);
  });
});
