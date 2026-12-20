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

describe("catalog owners (MK-106)", () => {
  it("lists the owners of a catalog, one status at a time", async () => {
    const { f, calls } = fakeFetch({ owners: [], nextCursor: null });
    const r = await bv(
      ["catalog", "owners", "list", "--status", "suspended", "--catalog", "shop", "--json"],
      f,
    );
    expect(r.code).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/catalogs/owners",
      query: { catalog: "shop", status: "suspended" },
    });
    expect((await bv(["catalog", "owners", "list", "--status", "gone"], f)).code).toBe(EXIT.USAGE);
  });

  it("suspend, pause and resume put one status; put takes a status and a rating", async () => {
    const { f, calls } = fakeFetch();
    expect((await bv(["catalog", "owners", "suspend", "store-9"], f)).code).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "PUT",
      path: "/api/v1/catalogs/owners",
      body: { catalog: "default", owners: [{ id: "store-9", status: "suspended" }] },
    });
    await bv(["catalog", "owners", "resume", "store-9", "--catalog", "shop"], f);
    expect(calls[1]?.body).toEqual({
      catalog: "shop",
      owners: [{ id: "store-9", status: "active" }],
    });
    await bv(["catalog", "owners", "put", "store-9", "paused", "4.5"], f);
    expect(calls[2]?.body).toEqual({
      catalog: "default",
      owners: [{ id: "store-9", status: "paused", rating: 4.5 }],
    });
    expect((await bv(["catalog", "owners", "put", "store-9", "7"], f)).code).toBe(EXIT.USAGE);
    expect((await bv(["catalog", "owners", "put", "store-9"], f)).code).toBe(EXIT.USAGE);
    expect((await bv(["catalog", "owners", "suspend"], f)).code).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(3);
  });

  it("delete removes the record by id", async () => {
    const { f, calls } = fakeFetch();
    const r = await bv(["catalog", "owners", "delete", "store 9", "--catalog", "shop"], f);
    expect(r.code).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "DELETE",
      path: "/api/v1/catalogs/owners",
      query: { catalog: "shop", id: "store 9" },
    });
  });

  it("the catalog-owners resource (erase and export) still dispatches on its own", async () => {
    const { f, calls } = fakeFetch({ erased: 0 });
    expect((await bv(["catalog-owners", "erase", "store-9", "--dry-run"], f)).code).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/catalogs/owners/erase",
      body: { owner: "store-9", dryRun: true },
    });
  });
});
