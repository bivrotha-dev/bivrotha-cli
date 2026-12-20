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
    const text = JSON.stringify({ days: 30, profiles: { total: 0 } });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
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

describe("network received", () => {
  it("calls GET /network/received with the window and property", async () => {
    const { f, urls } = fake();
    expect(await bv(["network", "received", "--days", "7", "--property", "p1", "--json"], f)).toBe(
      EXIT.OK,
    );
    const u = new URL(urls[0] ?? "");
    expect(u.pathname).toBe("/api/v1/network/received");
    expect([u.searchParams.get("days"), u.searchParams.get("propertyId")]).toEqual(["7", "p1"]);
  });

  it("refuses a window outside 1 to 90 without calling", async () => {
    const { f, urls } = fake();
    expect(await bv(["network", "received", "--days", "91"], f)).toBe(EXIT.USAGE);
    expect(await bv(["network", "received", "--days", "x"], f)).toBe(EXIT.USAGE);
    expect(urls).toEqual([]);
  });
});
