import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import {
  backtestBody,
  configBody,
  itemAudienceBody,
  outcomesOf,
  queryBody,
  tuneBody,
  weightsFlag,
} from "./lookalike.ts";

const mem = (): Secrets => {
  const m: Record<string, string> = {};
  return {
    kind: "memory",
    get: (k) => m[k],
    set: (k, v) => {
      m[k] = v;
    },
    delete: (k) => void delete m[k],
  };
};

function fakeFetch(routes: Record<string, [number, unknown]>) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0] ?? "";
    calls.push({ method, path, ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
    const [status, body] = routes[`${method} ${path}`] ?? [404, { error: { code: "not_found" } }];
    const text = JSON.stringify(body);
    return {
      ok: status < 300,
      status,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const io = () => {
  const o: string[] = [];
  const e: string[] = [];
  return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
};
const deps = {
  env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
  secrets: mem(),
  tty: false,
};
const bv = (argv: string[], f: typeof fetch, out = io()) =>
  run([...argv, "--json", "--token", "t"], out.io, { ...deps, fetch: f });

describe("lookalike config", () => {
  it("sets the revenue stream a customer's value is read from (EV-51)", () => {
    expect(configBody(parseArgs(["x", "--ltv-stream", "gmv"]))).toEqual({ ltvStream: "gmv" });
  });

  it("sets the vector schema, lk.v1 or lk.v2 only, flags over --data (RC-97)", () => {
    expect(configBody(parseArgs(["x", "--schema", "lk.v2"]))).toEqual({ schema: "lk.v2" });
    expect(
      configBody(parseArgs(["x", "--data", '{"schema":"lk.v2"}', "--schema", "lk.v1"])),
    ).toEqual({ schema: "lk.v1" });
    expect(() => configBody(parseArgs(["x", "--schema", "lk.v3"]))).toThrow(/lk\.v1 or lk\.v2/);
    expect(() => configBody(parseArgs(["x", "--data", '{"schema":"v2"}']))).toThrow(
      /lk\.v1 or lk\.v2/,
    );
  });

  it("set builds the body from flags over --data and enforces the k floor", () => {
    const a = parseArgs([
      "lookalike",
      "config",
      "set",
      "--k",
      "100",
      "--horizon",
      "30",
      "--outcomes",
      "conversion, aov",
      "--network-opt-in",
      "--dp-epsilon",
      "0.5",
      "--data",
      '{"blockWeights":{"A":0.4},"k":60}',
    ]);
    expect(configBody(a)).toEqual({
      blockWeights: { A: 0.4 },
      k: 100,
      horizonDays: 30,
      outcomes: ["conversion", "aov"],
      networkOptIn: true,
      dpEpsilon: 0.5,
    });
    expect(configBody(parseArgs(["x", "--no-network-opt-in", "--dp-off"]))).toEqual({
      networkOptIn: false,
      dpEpsilon: null,
    });
    // below the floor is rejected, never clamped; also through --data
    expect(() => configBody(parseArgs(["x", "--k", "49"]))).toThrow(/\[50, 1000\]/);
    expect(() => configBody(parseArgs(["x", "--data", '{"k":10}']))).toThrow(/privacy floor/);
    expect(() => configBody(parseArgs(["x", "--k", "1001"]))).toThrow();
    expect(() => configBody(parseArgs(["x", "--horizon", "6"]))).toThrow(/\[7, 180\]/);
    expect(() => configBody(parseArgs(["x", "--dp-epsilon", "0"]))).toThrow(/> 0/);
    expect(() => configBody(parseArgs(["x"]))).toThrow(/usage/);
  });

  it("get and set hit the management routes; a bad k exits INVALID without a request", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/lookalike/config": [200, { k: 50 }],
      "PUT /api/v1/lookalike/config": [200, { k: 200 }],
    });
    const o = io();
    expect(await bv(["lookalike", "config", "get"], f, o)).toBe(0);
    expect(JSON.parse(o.o.join(""))).toEqual({ k: 50 });
    expect(await bv(["lookalike", "config", "set", "--k", "200"], f)).toBe(0);
    expect(calls[1]).toMatchObject({ method: "PUT", body: { k: 200 } });
    expect(await bv(["lookalike", "config", "set", "--data", '{"k":5}'], f)).toBe(EXIT.INVALID);
    expect(calls).toHaveLength(2);
  });
});

describe("lookalike budget", () => {
  it("reads the property budget, narrowed with --property", async () => {
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      const text = JSON.stringify({ day: "2026-12-19", properties: [] });
      return {
        ok: true,
        status: 200,
        headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
        text: async () => text,
      };
    }) as unknown as typeof fetch;
    expect(await bv(["lookalike", "budget"], f)).toBe(0);
    expect(await bv(["lookalike", "budget", "--property", "p_1"], f)).toBe(0);
    expect(urls[0]).toContain("/api/v1/lookalike/budget");
    expect(urls[0]).not.toContain("propertyId");
    expect(urls[1]).toContain("propertyId=p_1");
  });
});

describe("lookalike index", () => {
  it("reads the index with its capacity and history; --no-history asks without it", async () => {
    const urls: string[] = [];
    const body = { status: "ready", rowCap: 10_000, history: [] };
    const f = (async (url: string) => {
      urls.push(url);
      return {
        ok: true,
        status: 200,
        headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
        text: async () => JSON.stringify(body),
      };
    }) as unknown as typeof fetch;
    const o = io();
    expect(await bv(["lookalike", "index"], f, o)).toBe(0);
    expect(JSON.parse(o.o.join(""))).toEqual(body);
    expect(await bv(["lookalike", "index", "--no-history"], f)).toBe(0);
    expect(urls[0]).toContain("/api/v1/lookalike/index");
    expect(urls[0]).not.toContain("history=");
    expect(urls[1]).toContain("history=0");
  });
});

describe("lookalike seeds", () => {
  it("ls, add and rm", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/lookalike/seeds": [200, []],
      "POST /api/v1/lookalike/seeds": [201, { id: "sd_1" }],
      "DELETE /api/v1/lookalike/seeds/sd%201": [204, null],
    });
    expect(await bv(["lookalike", "seeds", "ls"], f)).toBe(0);
    expect(
      await bv(["lookalike", "seeds", "add", "VIPs", "--source", "segment", "--ref", "seg_vip"], f),
    ).toBe(0);
    expect(calls[1]).toEqual({
      method: "POST",
      path: "/api/v1/lookalike/seeds",
      body: { name: "VIPs", source: "segment", ref: "seg_vip" },
    });
    expect(await bv(["lookalike", "seeds", "rm", "sd 1"], f)).toBe(0);
    expect(calls[2]).toMatchObject({ method: "DELETE", path: "/api/v1/lookalike/seeds/sd%201" });
    expect(await bv(["lookalike", "seeds", "add", "x", "--source", "csv", "--ref", "r"], f)).toBe(
      EXIT.USAGE,
    );
    expect(calls).toHaveLength(3);
  });
});

describe("lookalike seeds (RC-102)", () => {
  const AUD = "11111111-1111-4111-8111-111111111111";
  it("adds a seed with an exclude group and its own weights", async () => {
    const { f, calls } = fakeFetch({ "POST /api/v1/lookalike/seeds": [201, { id: "vip" }] });
    expect(
      await bv(
        [
          ...["lookalike", "seeds", "add", "Buyers", "--source", "audience", "--ref", AUD],
          ...["--exclude-source", "audience", "--exclude-ref", AUD.replace("1111", "2222")],
          "--weights=A=0.5,F=0",
        ],
        f,
      ),
    ).toBe(0);
    expect(calls[0]?.body).toEqual({
      name: "Buyers",
      source: "audience",
      ref: AUD,
      exclude: { source: "audience", ref: AUD.replace("1111", "2222") },
      blockWeights: { A: 0.5, F: 0 },
    });
  });
  it("adds a top-percentile seed and refuses a ref with it", async () => {
    const { f, calls } = fakeFetch({ "POST /api/v1/lookalike/seeds": [201, { id: "top" }] });
    expect(
      await bv(
        [
          ...["lookalike", "seeds", "add", "Top", "--source", "top_percentile"],
          ...["--metric", "orders", "--window", "180", "--percentile", "80", "--within", AUD],
        ],
        f,
      ),
    ).toBe(0);
    expect(calls[0]?.body).toEqual({
      name: "Top",
      source: "top_percentile",
      definition: { metric: "orders", windowDays: 180, percentile: 80, within: AUD },
    });
    for (const bad of [
      ["--source", "top_percentile", "--ref", AUD],
      ["--source", "top_percentile", "--metric", "orders", "--ref", AUD],
      ["--source", "top_percentile", "--metric", "visits"],
      ["--source", "top_percentile", "--metric", "property"],
      ["--source", "top_percentile", "--metric", "orders", "--window", "7"],
      ["--source", "audience", "--ref", AUD, "--exclude-source", "audience"],
    ])
      expect(await bv(["lookalike", "seeds", "add", "x", ...bad], f)).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(1);
  });
  it("previews without a name and sets best_customers", async () => {
    const { f, calls } = fakeFetch({
      "POST /api/v1/lookalike/seeds/preview": [200, { status: "ok" }],
      "PUT /api/v1/lookalike/seeds/best_customers": [200, { id: "best_customers" }],
    });
    expect(
      await bv(["lookalike", "seeds", "preview", "--source", "audience", "--ref", AUD], f),
    ).toBe(0);
    expect(calls[0]).toEqual({
      method: "POST",
      path: "/api/v1/lookalike/seeds/preview",
      body: { name: "preview", source: "audience", ref: AUD },
    });
    expect(
      await bv(["lookalike", "seeds", "set-best", "--metric", "aov", "--percentile", "95"], f),
    ).toBe(0);
    expect(calls[1]).toEqual({
      method: "PUT",
      path: "/api/v1/lookalike/seeds/best_customers",
      body: { definition: { metric: "aov", percentile: 95 } },
    });
    expect(await bv(["lookalike", "seeds", "set-best"], f)).toBe(EXIT.USAGE);
  });
});

describe("lookalike query", () => {
  it("builds the edge-shaped body", () => {
    const dir = `${process.env.TMPDIR ?? "/tmp"}/bv-lk-${Date.now()}`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/ctx.json`, '{"localHour":21}');
    expect(
      queryBody(
        parseArgs([
          "lookalike",
          "query",
          "--context",
          `@${dir}/ctx.json`,
          "--anonymous-id",
          "a_1",
          "--consent",
          "personalization_site",
          "--scope",
          "auto",
          "--outcomes",
          "conversion,categories",
          "--explain",
        ]),
      ),
    ).toEqual({
      context: { localHour: 21 },
      subject: { anonymousId: "a_1" },
      consent: { purposes: ["personalization_site"] },
      scope: "auto",
      outcomes: ["conversion", "categories"],
      explain: true,
    });
    expect(
      queryBody(parseArgs(["x", "--outcomes", "next_attributes,attribute:attributes.era"])),
    ).toMatchObject({ outcomes: ["next_attributes", "attribute:attributes.era"] });
    expect(queryBody(parseArgs(["x", "--account-id", "u"]))).toEqual({
      subject: { accountId: "u" },
    });
    expect(() => queryBody(parseArgs(["x", "--scope", "everywhere"]))).toThrow(/usage/);
    expect(() => queryBody(parseArgs(["x", "--context", "[1]"]))).toThrow(/JSON object/);
    expect(() => queryBody(parseArgs(["x", "--anonymous-id", "a", "--account-id", "u"]))).toThrow();
  });

  it("posts to the management query route and prints the answer", async () => {
    const answer = { status: "ok", support: 214, conversion: { rate: 0.07 } };
    const { f, calls } = fakeFetch({ "POST /api/v1/lookalike/query": [200, answer] });
    const o = io();
    expect(await bv(["lookalike", "query", "--context", '{"utm":{"source":"tiktok"}}'], f, o)).toBe(
      0,
    );
    expect(calls[0]?.body).toEqual({ context: { utm: { source: "tiktok" } } });
    expect(JSON.parse(o.o.join(""))).toEqual(answer);
  });
});

describe("lookalike block weights", () => {
  it("--weights is A=0.2,F=0.4 over --data's blocks; --preset names a set", () => {
    expect(weightsFlag("A=0.2, f=0.4")).toEqual({ A: 0.2, F: 0.4 });
    for (const bad of ["", "G=0.2", "A=1.2", "A=-1", "A", "A=x", "A="])
      expect(() => weightsFlag(bad), bad).toThrow(/weights/);
    const set = (...argv: string[]) =>
      configBody(parseArgs(["lookalike", "config", "set", ...argv]));
    expect(set("--weights=A=0.2,F=0.4")).toEqual({ blockWeights: { A: 0.2, F: 0.4 } });
    expect(set("--preset=cold_start")).toEqual({ blockWeightsPreset: "cold_start" });
    expect(set("--weights=F=0.5", "--data", '{"blockWeights":{"A":0.3}}')).toEqual({
      blockWeights: { A: 0.3, F: 0.5 },
    });
    expect(() => set("--preset=cold_start", "--weights=F=0.5")).toThrow(/not both/);
    expect(() => set("--preset=cold_start", "--data", '{"blockWeights":{"A":0.3}}')).toThrow(
      /not both/,
    );
  });
  it("a value flag written without = is refused with the fix, not misread", () => {
    // `--weights A=0.2` parses as a bare switch plus a positional (--preset takes a word: PF-123)
    expect(() =>
      configBody(parseArgs(["lookalike", "config", "set", "--weights", "A=0.2"])),
    ).toThrow(/--weights=<value>/);
  });
  it("backtest run and tune bodies", () => {
    const b = (...argv: string[]) =>
      backtestBody(parseArgs(["lookalike", "backtest", "run", ...argv]));
    expect(b("--horizon", "14", "--weights=A=0.2,F=0.4")).toEqual({
      horizonDays: 14,
      blockWeights: { A: 0.2, F: 0.4 },
    });
    expect(b("--preset=behaviour")).toEqual({ blockWeightsPreset: "behaviour" });
    expect(b()).toEqual({});
    expect(() => b("--horizon", "3")).toThrow(/horizon/);
    const t = (...argv: string[]) => tuneBody(parseArgs(["lookalike", "tune", ...argv]));
    expect(t("--metric=auc", "--horizon", "21", "--data", '{"sampleMax":500}')).toEqual({
      metric: "auc",
      horizonDays: 21,
      sampleMax: 500,
    });
    expect(t()).toEqual({});
    expect(() => t("--metric=recall")).toThrow(/metric/);
  });
  it("tune POSTs to /lookalike/tune and prints the queued run", async () => {
    const { f, calls } = fakeFetch({
      "POST /api/v1/lookalike/tune": [202, { id: "t_1", kind: "tune" }],
    });
    const o = io();
    expect(await bv(["lookalike", "tune", "--metric=auc"], f, o)).toBe(0);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/lookalike/tune",
      body: { metric: "auc" },
    });
    expect(JSON.parse(o.o.join(""))).toEqual({ id: "t_1", kind: "tune" });
  });
});

describe("lookalike backtest", () => {
  it("run and show", async () => {
    const { f, calls } = fakeFetch({
      "POST /api/v1/lookalike/backtests": [202, { id: "bt_1" }],
      "GET /api/v1/lookalike/backtests/bt_1": [200, { id: "bt_1", result: { auc: 0.7 } }],
    });
    expect(await bv(["lookalike", "backtest", "run", "--data", '{"horizonDays":30}'], f)).toBe(0);
    expect(calls[0]?.body).toEqual({ horizonDays: 30 });
    expect(await bv(["lookalike", "backtest", "show", "bt_1"], f)).toBe(0);
    expect(await bv(["lookalike", "backtest", "show"], f)).toBe(EXIT.USAGE);
    expect(await bv(["lookalike", "nope"], f)).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(2);
  });

  it("show --outcomes keeps the per-outcome metrics; series and ls pass their filters", async () => {
    const result = {
      modes: { full: { auc: 0.7 } },
      outcomes: { sizes: { n: 9, hit_at_5: 0.7 }, best_send_hour: { n: 9 }, aov: { n: 3 } },
    };
    const { f, calls } = fakeFetch({
      "GET /api/v1/lookalike/backtests/bt_1": [200, { id: "bt_1", status: "done", result }],
      "GET /api/v1/lookalike/backtests/series": [200, { points: [] }],
      "GET /api/v1/lookalike/backtests": [200, []],
    });
    const o = io();
    expect(await bv(["lookalike", "backtest", "show", "bt_1", "--outcomes=sizes,nope"], f, o)).toBe(
      0,
    );
    expect(JSON.parse(o.o.join(""))).toEqual({
      id: "bt_1",
      status: "done",
      outcomes: { sizes: { n: 9, hit_at_5: 0.7 } },
      notReported: ["nope"],
    });
    expect(
      await bv(
        [
          "lookalike",
          "backtest",
          "series",
          "--metric=outcomes.sizes.hit_at_5",
          "--auto",
          "--limit",
          "12",
        ],
        f,
      ),
    ).toBe(0);
    expect(calls[1]?.path).toBe("/api/v1/lookalike/backtests/series");
    expect(await bv(["lookalike", "backtest", "ls", "--no-auto"], f)).toBe(0);
    expect(calls[2]?.path).toBe("/api/v1/lookalike/backtests");
    expect(outcomesOf({ id: "b", result: { outcomes: result.outcomes } }, "all")).toMatchObject({
      outcomes: result.outcomes,
    });
    expect(outcomesOf({ id: "b", result: null }, "all")).toMatchObject({ outcomes: {} });
  });

  it("--help prints the lookalike reference", async () => {
    const o = io();
    expect(await run(["lookalike", "--help"], o.io, deps)).toBe(0);
    expect(o.o.join("")).toContain("bivrotha lookalike seeds add");
  });
});

describe("RC-108, RC-111: score --explain, item-audience", () => {
  it("score keeps explain; item-audience builds its body from flags", () => {
    expect(queryBody(parseArgs(["lookalike", "score", "--seed", "s", "--explain"]))).toMatchObject({
      explain: true,
    });
    const b = (...argv: string[]) =>
      itemAudienceBody(parseArgs(["lookalike", "item-audience", ...argv]));
    expect(
      b("--item", "sku-1", "--catalog", "shop", "--min-cosine", "0.7", "--save", "dress-fans"),
    ).toEqual({
      itemId: "sku-1",
      catalog: "shop",
      minCosine: 0.7,
      save: { name: "dress-fans" },
    });
    expect(b("--attributes", '{"category":"Dresses"}')).toEqual({
      attributes: { category: "Dresses" },
    });
    expect(() => b()).toThrow(/item-audience/);
    expect(() => b("--item", "a", "--attributes", "{}")).toThrow(/item-audience/);
    expect(() => b("--item", "a", "--min-cosine", "2")).toThrow(/min-cosine/);
  });
});
