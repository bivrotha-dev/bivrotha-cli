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

describe("catalog offers (MK-72)", () => {
  it("list reads one item's offers and channels the catalog's", async () => {
    const { f, calls } = fakeFetch({ offers: [] });
    expect((await bv(["catalog", "offers", "list", "i1", "--catalog", "shop"], f)).code).toBe(
      EXIT.OK,
    );
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/catalogs/offers",
      query: { catalog: "shop", id: "i1" },
    });
    await bv(["catalog", "offers", "channels"], f);
    expect(calls[1]).toMatchObject({ method: "GET", query: { catalog: "default" } });
    expect(calls[1]?.query.id).toBeUndefined();
    expect((await bv(["catalog", "offers", "list"], f)).code).toBe(EXIT.USAGE);
  });

  it("put sends the whole set as given", async () => {
    const { f, calls } = fakeFetch();
    const set = [{ channel: "own-shop", url: "https://a.example/i1", price: 40, currency: "USD" }];
    const r = await bv(["catalog", "offers", "put", "i1", "--data", JSON.stringify(set)], f);
    expect(r.code).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "PUT",
      path: "/api/v1/catalogs/offers",
      body: { catalog: "default", id: "i1", offers: set },
    });
    expect((await bv(["catalog", "offers", "put", "i1", "--data", "{}"], f)).code).toBe(EXIT.USAGE);
    expect((await bv(["catalog", "offers", "put", "i1"], f)).code).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(1);
  });

  it("delete names the channel, and optionally one listing", async () => {
    const { f, calls } = fakeFetch();
    await bv(["catalog", "offers", "delete", "i1", "market-b", "9", "--catalog", "shop"], f);
    expect(calls[0]).toMatchObject({
      method: "DELETE",
      path: "/api/v1/catalogs/offers",
      query: { catalog: "shop", id: "i1", channel: "market-b", externalId: "9" },
    });
    expect((await bv(["catalog", "offers", "delete", "i1"], f)).code).toBe(EXIT.USAGE);
  });
});
