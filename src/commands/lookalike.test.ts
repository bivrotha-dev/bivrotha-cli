import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { configBody, queryBody } from "./lookalike.ts";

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

  it("--help prints the lookalike reference", async () => {
    const o = io();
    expect(await run(["lookalike", "--help"], o.io, deps)).toBe(0);
    expect(o.o.join("")).toContain("bivrotha lookalike seeds add");
  });
});
