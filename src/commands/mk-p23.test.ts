import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

// MK-31, MK-35, MK-55: item analytics, unmet demand and group compare.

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

describe("items, unmet demand and groups (MK-P23)", () => {
  it("time-to-convert takes item flags, cohort and within", async () => {
    expect(
      await bv([
        "query",
        "time-to-convert",
        "listing_published",
        "--goal",
        "listing_sold",
        "--unit",
        "item",
        "--cohort",
        "week",
        "--within",
        "30,60,90",
        "--by",
        "attr.category",
      ]),
    ).toBe(EXIT.OK);
    const u = new URL(last().url);
    expect(u.pathname).toBe("/api/v1/analytics/time-to-convert");
    expect(u.searchParams.get("unit")).toBe("item");
    expect(u.searchParams.get("cohort")).toBe("week");
    expect(u.searchParams.get("within")).toBe("30,60,90");
    expect(u.searchParams.get("by")).toBe("attr.category");
  });

  it("a funnel by group:<kind>", async () => {
    expect(await bv(["query", "funnel", "joined,posted", "--group-by", "group:community"])).toBe(
      EXIT.OK,
    );
    expect(new URL(last().url).searchParams.get("by")).toBe("group:community");
  });

  it("query search-gaps reads unmet demand and refuses an unknown by", async () => {
    expect(
      await bv([
        "query",
        "search-gaps",
        "--by",
        "category,brand",
        "--k",
        "20",
        "--include-queries",
      ]),
    ).toBe(EXIT.OK);
    const u = new URL(last().url);
    expect(u.pathname).toBe("/api/v1/analytics/search-gaps");
    expect(u.searchParams.get("by")).toBe("category,brand");
    expect(u.searchParams.get("k")).toBe("20");
    expect(u.searchParams.get("includeQueries")).toBe("true");
    const before = calls.length;
    expect(await bv(["query", "search-gaps", "--by", "colour"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });

  it("group compare posts the two groups and the events", async () => {
    expect(
      await bv([
        "group",
        "compare",
        "srv_1",
        "srv_2",
        "--events",
        "signup,post",
        "--measure",
        "uniques",
      ]),
    ).toBe(EXIT.OK);
    expect(new URL(last().url).pathname).toBe("/api/v1/analytics/groups/compare");
    const body = JSON.parse(String(last().init.body));
    expect(body).toMatchObject({
      a: "srv_1",
      b: "srv_2",
      events: ["signup", "post"],
      measure: "uniques",
    });
    const before = calls.length;
    expect(await bv(["group", "compare", "srv_1", "srv_2"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });
});
