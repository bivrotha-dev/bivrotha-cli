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

describe("attribution beyond shop conversions (AJ-98)", () => {
  it("reads and sets the attribution settings", async () => {
    const { f, calls } = fakeFetch({ channelRules: [], codeParams: ["ref"] });
    expect((await bv(["attribution", "settings", "get", "--json"], f)).code).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/analytics/attribution/settings",
    });
    const rules = [{ channel: "Community", when: { referrerHost: ["example-chat.com"] } }];
    await bv(
      [
        "attribution",
        "settings",
        "set",
        "--data",
        JSON.stringify({ channelRules: rules }),
        "--code-params",
        "ref, promo",
        "--json",
      ],
      f,
    );
    expect(calls[1]).toMatchObject({
      method: "PUT",
      path: "/api/v1/analytics/attribution/settings",
      body: { channelRules: rules, codeParams: ["ref", "promo"] },
    });
    // nothing to set, and an unknown word, are usage errors
    expect((await bv(["attribution", "settings", "set"], f)).code).toBe(EXIT.USAGE);
    expect((await bv(["attribution", "settings", "nope"], f)).code).toBe(EXIT.USAGE);
  });

  it("queries attribution of any conversion with conditions, a value and a decay", async () => {
    const { f, calls } = fakeFetch({ rows: [], meta: {} });
    await bv(
      [
        "query",
        "attribution",
        "--conversion",
        "signup_completed",
        "--where",
        "attr.plan:eq:pro",
        "--where",
        "country:in:DE,FR",
        "--value-attr",
        "attr.seats",
        "--model",
        "time_decay",
        "--half-life-days",
        "14",
        "--group-by",
        "code",
        "--json",
      ],
      f,
    );
    const raw = calls[0];
    expect(raw).toMatchObject({
      path: "/api/v1/analytics/attribution",
      query: {
        conversion: "signup_completed",
        valueAttr: "attr.seats",
        model: "time_decay",
        halfLifeDays: "14",
        groupBy: "code",
      },
    });
    expect((await bv(["query", "attribution", "--group-by", "nope"], f)).code).toBe(EXIT.USAGE);
  });

  it("sends every --where as its own parameter and asks for the paths", async () => {
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      return {
        ok: true,
        status: 200,
        headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
        text: async () => "{}",
      };
    }) as unknown as typeof fetch;
    await bv(
      [
        "query",
        "attribution-paths",
        "--conversion",
        "signup_completed",
        "--where",
        "attr.plan:eq:pro",
        "--where",
        "country:in:DE,FR",
        "--limit",
        "10",
        "--channel",
        "referral",
        "--json",
      ],
      f,
    );
    const u = new URL(urls[0] as string);
    expect(u.pathname).toBe("/api/v1/analytics/attribution/paths");
    expect(u.searchParams.getAll("where")).toEqual(["attr.plan:eq:pro", "country:in:DE,FR"]);
    expect(u.searchParams.get("limit")).toBe("10");
    expect(u.searchParams.get("channel")).toBe("referral");
  });
});
