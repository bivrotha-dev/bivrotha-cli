import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

// AJ-99, AJ-107, AJ-101: `query subscriptions`, `--unit` and `audiences from-report`.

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
const calls: { url: string; init: RequestInit }[] = [];
const f = (async (url: string, init: RequestInit) => {
  calls.push({ url, init });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ change: -4, contributors: [] }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_ORG: "00000000-0000-0000-0000-000000000001",
};
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });
const last = () => calls.at(-1) as { url: string; init: RequestInit };

describe("subscription metrics, group units and report audiences (AJ-P41)", () => {
  it("query subscriptions reads the metrics with its options", async () => {
    expect(
      await bv(["query", "subscriptions", "--by", "plan", "--grain", "week", "--currency", "USD"]),
    ).toBe(EXIT.OK);
    const u = new URL(last().url);
    expect(u.pathname).toBe("/api/v1/analytics/subscriptions");
    expect(u.searchParams.get("by")).toBe("plan");
    expect(u.searchParams.get("grain")).toBe("week");
    expect(u.searchParams.get("currency")).toBe("USD");
  });

  it("query subscriptions refuses a by it does not know", async () => {
    const before = calls.length;
    expect(await bv(["query", "subscriptions", "--by", "country"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });

  it("--unit counts groups in a funnel, retention and time to convert", async () => {
    expect(await bv(["query", "funnel", "signup,buy", "--unit", "group:store"])).toBe(EXIT.OK);
    expect(new URL(last().url).searchParams.get("unit")).toBe("group:store");
    expect(await bv(["query", "retention", "--unit", "group:store"])).toBe(EXIT.OK);
    expect(new URL(last().url).searchParams.get("unit")).toBe("group:store");
    expect(
      await bv(["query", "time-to-convert", "signup", "--goal", "buy", "--unit", "group:store"]),
    ).toBe(EXIT.OK);
    const u = new URL(last().url);
    expect(u.pathname).toBe("/api/v1/analytics/time-to-convert");
    expect(u.searchParams.get("start")).toBe("signup");
    expect(u.searchParams.get("goal")).toBe("buy");
    expect(u.searchParams.get("unit")).toBe("group:store");
  });

  it("--unit refuses what is not a unit", async () => {
    const before = calls.length;
    expect(await bv(["query", "funnel", "a,b", "--unit", "group:Bad"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });

  it("audiences from-report posts the report and the cell", async () => {
    expect(
      await bv([
        "audiences",
        "from-report",
        "Dropped at step 2",
        "--kind",
        "funnel",
        "--params",
        JSON.stringify({ steps: "a,b", from: "2026-12-01", to: "2026-12-14" }),
        "--cell",
        JSON.stringify({ reached: 1 }),
        "--k-min",
        "100",
        "--live",
      ]),
    ).toBe(EXIT.OK);
    expect(new URL(last().url).pathname).toBe("/api/v1/audiences/from-report");
    expect(last().init.method).toBe("POST");
    expect(JSON.parse(String(last().init.body))).toEqual({
      name: "Dropped at step 2",
      kind: "funnel",
      params: { steps: "a,b", from: "2026-12-01", to: "2026-12-14" },
      cell: { reached: 1 },
      kMin: 100,
      mode: "live",
    });
  });

  it("audiences from-report needs the report and the cell", async () => {
    const before = calls.length;
    expect(await bv(["audiences", "from-report", "x", "--kind", "funnel"])).toBe(EXIT.USAGE);
    expect(await bv(["audiences", "from-report", "x", "--kind", "query", "--cell", "{}"])).toBe(
      EXIT.USAGE,
    );
    expect(calls.length).toBe(before);
  });
});
