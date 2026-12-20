import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_API_KEY: "bvk_x",
        BIVROTHA_PROPERTY_ID: "p",
      },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  ).then((code) => ({ code, out: out.join(""), err: err.join("") }));
};

describe("catalogs availability and signals (MK-73, MK-76)", () => {
  it("--sold sends one item to the edge", async () => {
    const { f, calls } = fakeFetch({ updated: 1, unknown: [] });
    const r = await bv(
      ["catalogs", "availability", "--catalog", "shop", "--id", "i1", "--sold"],
      f,
    );
    expect(r.code).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/v1/catalogs/availability",
      body: { catalog: "shop", items: [{ id: "i1", available: false }] },
    });
  });

  it("--available takes stock, channel and listing id; one of --sold and --available is required", async () => {
    const { f, calls } = fakeFetch();
    await bv(
      [
        "catalogs",
        "availability",
        "--id",
        "i1",
        "--available",
        "--stock",
        "4",
        "--channel",
        "market-b",
        "--external-id",
        "9",
      ],
      f,
    );
    expect(calls[0]?.body).toEqual({
      catalog: "default",
      items: [{ id: "i1", available: true, stock: 4, channel: "market-b", externalId: "9" }],
    });
    expect((await bv(["catalogs", "availability", "--id", "i1"], f)).code).toBe(EXIT.USAGE);
    expect(
      (await bv(["catalogs", "availability", "--id", "i1", "--sold", "--available"], f)).code,
    ).toBe(EXIT.USAGE);
    expect(
      (await bv(["catalogs", "availability", "--id", "i1", "--sold", "--stock", "x"], f)).code,
    ).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(1);
  });

  it("signals put reads the file and goes to the management route; a bad file is a usage error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-sig-"));
    const file = join(dir, "signals.json");
    const signals = [{ id: "i1", views: 5, asOf: "2026-12-20T00:00:00Z", semantics: "daily" }];
    writeFileSync(file, JSON.stringify(signals));
    const { f, calls } = fakeFetch({ stored: 1, unknown: [] });
    expect(
      (await bv(["catalogs", "signals", "put", "-f", file, "--catalog", "shop"], f)).code,
    ).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "PUT",
      path: "/api/v1/catalogs/items/signals",
      body: { catalog: "shop", signals },
    });
    writeFileSync(file, "{}");
    expect((await bv(["catalogs", "signals", "put", "-f", file], f)).code).toBe(EXIT.USAGE);
    expect((await bv(["catalogs", "signals", "put"], f)).code).toBe(EXIT.USAGE);
  });

  it("signals get reads one item", async () => {
    const { f, calls } = fakeFetch({ days: [] });
    await bv(["catalogs", "signals", "get", "--id", "i1"], f);
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/catalogs/items/signals",
      query: { catalog: "default", id: "i1" },
    });
  });
});
