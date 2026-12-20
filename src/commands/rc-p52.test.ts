import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";

// `recommend demand` (RC-112) and `catalogs put --derived-from --group-by` (RC-113).
function fakeFetch(answers: unknown[] = [{}]) {
  const calls: { method: string; url: URL; body: Record<string, unknown> }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      method: init?.method ?? "GET",
      url: new URL(url),
      body: JSON.parse(init?.body ?? "{}"),
    });
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)];
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(answer),
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const out: string[] = [];
const bv = (argv: string[], f: typeof fetch) =>
  run(
    [...argv, "--json", "--token", "t", "--org", "o1"],
    { out: (s: string) => void out.push(s), err: () => {} },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: { kind: "memory", get: () => undefined, set: () => {}, delete: () => {} },
      tty: false,
      fetch: f,
    },
  );

describe("recommend demand", () => {
  it("asks the demand route with the catalog and the dimension", async () => {
    const a = fakeFetch([
      { catalog: "shop", computedAt: null, kMin: 50, rows: [], nextCursor: null },
    ]);
    const argv = ["recommend", "demand", "--catalog", "shop", "--dimension", "brand"];
    expect(await bv(argv, a.f)).toBe(EXIT.OK);
    expect(a.calls[0]?.method).toBe("GET");
    expect(a.calls[0]?.url.pathname).toBe("/api/v1/recommend/demand");
    expect(a.calls[0]?.url.searchParams.get("catalog")).toBe("shop");
    expect(a.calls[0]?.url.searchParams.get("dimension")).toBe("brand");
  });

  it("defaults to the default catalog and sends no dimension", async () => {
    const a = fakeFetch();
    expect(await bv(["recommend", "demand"], a.f)).toBe(EXIT.OK);
    expect(a.calls[0]?.url.searchParams.get("catalog")).toBe("default");
    expect(a.calls[0]?.url.searchParams.has("dimension")).toBe(false);
  });

  it("--all follows nextCursor and joins the rows", async () => {
    const a = fakeFetch([
      { catalog: "shop", rows: [{ value: "a" }], nextCursor: "c1" },
      { catalog: "shop", rows: [{ value: "b" }], nextCursor: null },
    ]);
    expect(await bv(["recommend", "demand", "--catalog", "shop", "--all"], a.f)).toBe(EXIT.OK);
    expect(a.calls).toHaveLength(2);
    expect(a.calls[1]?.url.searchParams.get("cursor")).toBe("c1");
    expect(JSON.parse(out.at(-1) ?? "{}").rows).toEqual([{ value: "a" }, { value: "b" }]);
  });

  it("refuses a dimension, a floor under 50 and a limit out of range without a request", async () => {
    const a = fakeFetch();
    expect(await bv(["recommend", "demand", "--dimension", "color"], a.f)).toBe(EXIT.USAGE);
    expect(await bv(["recommend", "demand", "--min-interested", "10"], a.f)).toBe(EXIT.USAGE);
    expect(await bv(["recommend", "demand", "--limit", "500"], a.f)).toBe(EXIT.USAGE);
    expect(a.calls).toHaveLength(0);
  });
});

describe("catalogs put", () => {
  it("sends derivedFrom and groupBy together", async () => {
    const a = fakeFetch();
    const argv = ["catalogs", "put", "sellers", "--derived-from", "shop", "--group-by", "owner"];
    expect(await bv(argv, a.f)).toBe(EXIT.OK);
    expect(a.calls[0]?.method).toBe("PUT");
    expect(a.calls[0]?.url.pathname).toBe("/api/v1/catalogs");
    expect(a.calls[0]?.body).toMatchObject({
      name: "sellers",
      derivedFrom: "shop",
      groupBy: "owner",
    });
  });

  it("none for both turns a derived catalog back into an ordinary one", async () => {
    const a = fakeFetch();
    const argv = ["catalogs", "put", "sellers", "--derived-from", "none", "--group-by", "none"];
    expect(await bv(argv, a.f)).toBe(EXIT.OK);
    expect(a.calls[0]?.body).toMatchObject({ derivedFrom: null, groupBy: null });
  });

  it("sends neither when the flags are left out", async () => {
    const a = fakeFetch();
    expect(await bv(["catalogs", "put", "shop", "--description", "d"], a.f)).toBe(EXIT.OK);
    expect(a.calls[0]?.body).toEqual({ name: "shop", description: "d" });
  });

  it("refuses one flag without the other", async () => {
    const a = fakeFetch();
    expect(await bv(["catalogs", "put", "s", "--derived-from", "shop"], a.f)).toBe(EXIT.USAGE);
    expect(await bv(["catalogs", "put", "s", "--group-by", "owner"], a.f)).toBe(EXIT.USAGE);
    expect(a.calls).toHaveLength(0);
  });
});
