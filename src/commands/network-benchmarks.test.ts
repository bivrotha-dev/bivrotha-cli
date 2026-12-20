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

describe("network benchmarks and metrics (IN-87, IN-88)", () => {
  it("benchmarks asks for the series window and the csv format", async () => {
    const { f, urls } = fake();
    expect(
      await bv(
        [
          "network",
          "benchmarks",
          "--from",
          "2026-12-01",
          "--interval",
          "week",
          "--format",
          "csv",
          "--json",
        ],
        f,
      ),
    ).toBe(EXIT.OK);
    const u = new URL(urls[0] ?? "");
    expect(u.pathname).toBe("/api/v1/network-insights/benchmarks");
    expect(["series", "from", "interval", "format"].map((k) => u.searchParams.get(k))).toEqual([
      "1",
      "2026-12-01",
      "week",
      "csv",
    ]);
  });
  it("benchmarks without a series leaves the window out", async () => {
    const { f, urls } = fake();
    expect(await bv(["network", "benchmarks", "--json"], f)).toBe(EXIT.OK);
    expect(new URL(urls[0] ?? "").searchParams.get("series")).toBeNull();
  });
  it("benchmarks refuses a bad interval, format or date", async () => {
    const { f, urls } = fake();
    for (const bad of [
      ["--interval", "year"],
      ["--format", "xml"],
      ["--from", "soon"],
    ])
      expect(await bv(["network", "benchmarks", ...bad, "--json"], f)).toBe(EXIT.USAGE);
    expect(urls).toEqual([]);
  });
  it("metrics reads GET /network-insights/metrics", async () => {
    const { f, urls } = fake();
    expect(await bv(["network", "metrics", "--json"], f)).toBe(EXIT.OK);
    expect(new URL(urls[0] ?? "").pathname).toBe("/api/v1/network-insights/metrics");
  });
});
