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

const fake = () => {
  const urls: string[] = [];
  const f = async (url: string) => {
    urls.push(url);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify({ items: [] }),
    };
  };
  return { f: f as unknown as typeof fetch, urls };
};

const bv = (argv: string[], f: typeof fetch) =>
  run(
    [...argv, "--token", "t"],
    { out: () => {}, err: () => {} },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  );

describe("network ledger and contributions (IN-84)", () => {
  it("ledger calls GET /network/ledger with the window and property", async () => {
    const { f, urls } = fake();
    expect(
      await bv(
        [
          "network",
          "ledger",
          "--from",
          "2026-12-01",
          "--to",
          "today",
          "--property",
          "p1",
          "--json",
        ],
        f,
      ),
    ).toBe(EXIT.OK);
    const u = new URL(urls[0] ?? "");
    expect(u.pathname).toBe("/api/v1/network/ledger");
    expect([
      u.searchParams.get("from"),
      u.searchParams.get("to"),
      u.searchParams.get("propertyId"),
    ]).toEqual(["2026-12-01", "today", "p1"]);
  });
  it("ledger refuses a date that is not one", async () => {
    const { f, urls } = fake();
    expect(await bv(["network", "ledger", "--from", "last week", "--json"], f)).toBe(EXIT.USAGE);
    expect(urls).toEqual([]);
  });
  it("contributions asks for one person and needs the person", async () => {
    const { f, urls } = fake();
    expect(await bv(["network", "contributions", "u_1", "--json"], f)).toBe(EXIT.OK);
    const u = new URL(urls[0] ?? "");
    expect([u.pathname, u.searchParams.get("subject")]).toEqual([
      "/api/v1/network/contributions",
      "u_1",
    ]);
    expect(await bv(["network", "contributions", "--json"], f)).toBe(EXIT.USAGE);
  });
});
