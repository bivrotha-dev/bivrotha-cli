import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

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

type Call = { method: string; path: string; query: Record<string, string>; body?: unknown };
function fakeFetch(reply: unknown = { ok: true }) {
  const calls: Call[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const u = new URL(url);
    calls.push({
      method: init?.method ?? "GET",
      path: u.pathname,
      query: Object.fromEntries(u.searchParams),
      body: init?.body ? JSON.parse(init.body) : undefined,
    });
    const text = JSON.stringify(reply);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const bv = (argv: string[], f: typeof fetch) => {
  const out: string[] = [];
  const err: string[] = [];
  return run(
    [...argv, "--token", "t"],
    { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  ).then((code) => ({ code, out: out.join(""), err: err.join("") }));
};

const P = "0193f0c2-7c1a-7d4e-9a51-3f2b8f0d1e30";

describe("attribution touch types and conversions (MK-53, MK-54)", () => {
  it("lists, sets and deletes a touch type", async () => {
    const { f, calls } = fakeFetch({ touchTypes: [] });
    expect((await bv(["attribution", "touch-types", "list", "--json"], f)).code).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/analytics/attribution/touch-types",
    });
    await bv(
      [
        "attribution",
        "touch-types",
        "set",
        "partner",
        "--url-param",
        "p",
        "--lookback-days",
        "14",
        "--weight",
        "0.5",
        "--json",
      ],
      f,
    );
    expect(calls[1]).toMatchObject({
      method: "PUT",
      body: { name: "partner", urlParam: "p", lookbackDays: 14, weight: 0.5 },
    });
    await bv(["attribution", "touch-types", "delete", "partner", "--json"], f);
    expect(calls[2]).toMatchObject({ method: "DELETE", query: { name: "partner" } });
    expect(
      (await bv(["attribution", "touch-types", "set", "partner", "--weight", "x"], f)).code,
    ).toBe(EXIT.USAGE);
  });

  it("reads and sets the conversions of a property", async () => {
    const { f, calls } = fakeFetch({ conversions: [] });
    await bv(["conversions", "get", "--property", P, "--json"], f);
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/analytics/conversions",
      query: { propertyId: P },
    });
    await bv(
      [
        "conversions",
        "set",
        "--property",
        P,
        "signup",
        "booking=fee",
        "--primary",
        "booking",
        "--json",
      ],
      f,
    );
    expect(calls[1]).toMatchObject({
      method: "PUT",
      body: {
        propertyId: P,
        conversions: [{ event: "signup" }, { event: "booking", valueAttr: "fee", primary: true }],
      },
    });
    await bv(["conversions", "reset", "--property", P, "--json"], f);
    expect(calls[2]).toMatchObject({ method: "DELETE", query: { propertyId: P } });
    expect((await bv(["conversions", "set", "--property", P, "a", "--primary", "b"], f)).code).toBe(
      EXIT.USAGE,
    );
  });

  it("queries attribution with a touch, a conversion and a grouping", async () => {
    const { f, calls } = fakeFetch({ rows: [], meta: {} });
    await bv(
      [
        "query",
        "attribution",
        "--touch",
        "partner",
        "--conversion",
        "signup",
        "--group-by",
        "touch_id",
        "--json",
      ],
      f,
    );
    expect(calls[0]).toMatchObject({
      path: "/api/v1/analytics/attribution",
      query: { touch: "partner", conversion: "signup", groupBy: "touch_id" },
    });
    expect((await bv(["query", "attribution", "--group-by", "nope"], f)).code).toBe(EXIT.USAGE);
  });
});
