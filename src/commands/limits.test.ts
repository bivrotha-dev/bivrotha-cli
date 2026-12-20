import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { HELP, run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { routesCell } from "./limits.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};
const BODY = {
  meters: [
    {
      meter: "activation_calls",
      label: "Lookups and recommendations",
      billed: true,
      routes: [
        { method: "post", path: "/v1/profiles/lookup", units: "per_subject", blockedAtCap: true },
        { method: "get", path: "/v1/profiles/{subject}", units: 1, blockedAtCap: true },
      ],
    },
    {
      meter: "segment_evals",
      label: "Segment evaluations",
      billed: false,
      deprecated: true,
      routes: [],
    },
  ],
  freeRoutes: [],
};
const RATES = {
  maxBatchEvents: 100,
  rateLimits: {
    algorithm: "token_bucket",
    perReplica: true,
    buckets: [
      {
        scope: "property",
        keyedBy: "property",
        ratePerSecond: 200,
        burst: 400,
        appliesTo: "every call; all keys of a property share it",
      },
      {
        scope: "ip",
        keyedBy: "client address",
        ratePerSecond: 200,
        burst: 400,
        appliesTo: "public-key calls only",
      },
    ],
  },
};

function cli(status = 200, body: unknown = BODY) {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    const text = JSON.stringify(body);
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => text };
  };
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) };
  const bv = (argv: string[]) =>
    run(argv, io, {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, calls, out, err };
}

describe("limits", () => {
  it("prints one row per meter with its routes, without a token", async () => {
    const c = cli();
    expect(await c.bv(["limits", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls[0]).toMatch(/\/api\/v1\/limits$/);
    const rows = JSON.parse(c.out.join(""));
    expect(rows[0]).toMatchObject({
      meter: "activation_calls",
      billed: true,
      routes: "POST /v1/profiles/lookup (per_subject)*; GET /v1/profiles/{subject} (1)*",
    });
    expect(rows[1]).toMatchObject({ meter: "segment_evals", deprecated: true, routes: "none" });
  });

  it("renders a route cell", () => {
    expect(routesCell([{ method: "get", path: "/v1/x", units: 1, blockedAtCap: false }])).toBe(
      "GET /v1/x (1)",
    );
  });

  it("exits non-zero when the document cannot be read", async () => {
    const c = cli(503);
    expect(await c.bv(["limits"])).not.toBe(EXIT.OK);
  });

  it("prints the edge's buckets as a table without a login", async () => {
    const c = cli(200, RATES);
    expect(await c.bv(["limits", "rates"])).toBe(EXIT.OK);
    expect(c.calls).toEqual(["https://edge.bivrotha.com/v1/limits"]);
    const text = c.out.join("");
    expect(text).toMatch(/SCOPE\s+KEYEDBY\s+RATEPERSECOND\s+BURST\s+APPLIESTO/);
    expect(text).toMatch(/property\s+property\s+200\s+400/);
    expect(text).toMatch(/ip\s+client address\s+200\s+400/);
  });

  it("-o json carries the whole rateLimits object; --edge picks the host", async () => {
    const c = cli(200, RATES);
    expect(await c.bv(["limits", "rates", "--edge", "http://edge.test", "-o", "json"])).toBe(
      EXIT.OK,
    );
    expect(c.calls).toEqual(["http://edge.test/v1/limits"]);
    const j = JSON.parse(c.out.join(""));
    expect(j.rateLimits.algorithm).toBe("token_bucket");
    expect(j.items).toHaveLength(2);
  });

  it("prints the limits of a profile, none for a cap that is not set (PF-112)", async () => {
    const profile = [
      { key: "traits_per_profile", max: 1000, per: "profile", past: "not stored", told: "warning" },
      { key: "identities_per_method", max: null, per: "method", past: "none", told: "none" },
    ];
    const c = cli(200, { ...BODY, profile });
    expect(await c.bv(["limits", "profile", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls).toEqual(["https://app.bivrotha.com/api/v1/limits"]);
    const rows = JSON.parse(c.out.join(""));
    expect(rows.map((r: { key: string; max: unknown }) => [r.key, r.max])).toEqual([
      ["traits_per_profile", 1000],
      ["identities_per_method", "none"],
    ]);
    expect(await cli(200, BODY).bv(["limits", "profile"])).not.toBe(EXIT.OK);
  });

  it("fails when the edge lists no buckets (an old edge)", async () => {
    const c = cli(200, { maxBatchEvents: 100 });
    expect(await c.bv(["limits", "rates"])).toBe(EXIT.UNAVAILABLE);
    expect(c.err.join("")).toContain("no rate-limit buckets");
  });

  it("is listed in the help and has its own help text", async () => {
    expect(HELP).toMatch(/\n {2}limits +what each meter counts/);
    const c = cli();
    expect(await c.bv(["limits", "--help"])).toBe(EXIT.OK);
    expect(c.out.join("")).toContain("bivrotha limits");
    expect(c.calls).toHaveLength(0);
  });
});
