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
function fakeFetch(routes: Record<string, unknown>) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
    const hit = routes[`${method} ${new URL(url).pathname}`];
    return {
      ok: hit !== undefined,
      status: hit === undefined ? 404 : 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(hit ?? { error: "not_found" }),
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}
const bv = async (argv: string[], f: typeof fetch) => {
  const o: string[] = [];
  const e: string[] = [];
  const code = await run(
    [...argv, "--token", "t", "--json"],
    {
      out: (s) => void o.push(s),
      err: (s) => void e.push(s),
    },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  );
  return { code, out: o.join(""), err: e.join("") };
};

describe("predictions scores", () => {
  it("get asks for history with a limit", async () => {
    const { f, calls } = fakeFetch({ "GET /api/v1/predictions/scores": { status: "scored" } });
    const r = await bv(
      ["predictions", "scores", "get", "churn", "u1", "--history", "--limit", "5"],
      f,
    );
    expect(r.code).toBe(EXIT.OK);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("name"), q.get("subject"), q.get("history"), q.get("limit")]).toEqual([
      "churn",
      "u1",
      "1",
      "5",
    ]);
  });
  it("get refuses a limit over 400", async () => {
    const { f, calls } = fakeFetch({});
    expect(
      (await bv(["predictions", "scores", "get", "churn", "u1", "--limit", "401"], f)).code,
    ).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });
  it("lookup posts the ids of the file in order, skipping blanks and comments", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-scores-"));
    const file = join(dir, "ids.txt");
    writeFileSync(file, "# ids\nb\n\na\n  c  \n");
    const { f, calls } = fakeFetch({
      "POST /api/v1/predictions/scores/lookup": { name: "churn", scores: [] },
    });
    const r = await bv(["predictions", "scores", "lookup", "churn", "--subjects-file", file], f);
    expect(r.code).toBe(EXIT.OK);
    expect(calls[0]?.body).toEqual({ name: "churn", subjects: ["b", "a", "c"] });
  });
  it("lookup refuses 1001 ids before any request", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-scores-"));
    const file = join(dir, "ids.txt");
    writeFileSync(file, Array.from({ length: 1001 }, (_, i) => `u${i}`).join("\n"));
    const { f, calls } = fakeFetch({});
    expect(
      (await bv(["predictions", "scores", "lookup", "churn", "--subjects-file", file], f)).code,
    ).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });
  it("the other predictions verbs still reach the resource", async () => {
    const { f, calls } = fakeFetch({ "GET /api/v1/predictions": [] });
    expect((await bv(["predictions", "list"], f)).code).toBe(EXIT.OK);
    expect(new URL(calls[0]?.url ?? "").pathname).toBe("/api/v1/predictions");
  });
});

describe("profiles changes settings", () => {
  it("get reads and set sends only the flags given", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/profiles/changes/settings": { scoreMoveMode: "delta" },
      "PUT /api/v1/profiles/changes/settings": { scoreMoveMode: "band" },
    });
    expect((await bv(["profiles", "changes", "settings", "get"], f)).code).toBe(EXIT.OK);
    expect((await bv(["profiles", "changes", "settings", "set", "--mode", "band"], f)).code).toBe(
      EXIT.OK,
    );
    expect(calls[1]?.body).toEqual({ scoreMoveMode: "band" });
    expect((await bv(["profiles", "changes", "settings", "set", "--mode", "zscore"], f)).code).toBe(
      EXIT.USAGE,
    );
    expect((await bv(["profiles", "changes", "settings", "set"], f)).code).toBe(EXIT.USAGE);
  });
});

describe("predictions scores <name> and history (AJ-65)", () => {
  it("lists a model's scores with the filters as query parameters", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/predictions/churn/scores": { items: [], total: 0, nextCursor: null },
    });
    const r = await bv(
      [
        "predictions",
        "scores",
        "churn",
        "--limit",
        "50",
        "--sort",
        "score",
        "--min-score",
        "0.5",
        "--min-percentile",
        "70",
      ],
      f,
    );
    expect(r.code).toBe(EXIT.OK);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect(["limit", "sort", "minScore", "minPercentile"].map((k) => q.get(k))).toEqual([
      "50",
      "score",
      "0.5",
      "70",
    ]);
    expect((await bv(["predictions", "scores", "churn", "--sort", "nope"], f)).code).toBe(
      EXIT.USAGE,
    );
  });
  it("--all follows nextCursor to the end", async () => {
    let n = 0;
    const calls: string[] = [];
    const f = (async (url: string) => {
      calls.push(url);
      const body =
        n++ === 0
          ? { items: [{ subject: "a" }], total: 2, nextCursor: "c1" }
          : { items: [{ subject: "b" }], total: 2, nextCursor: null };
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify(body),
      };
    }) as unknown as typeof fetch;
    expect((await bv(["predictions", "scores", "churn", "--all"], f)).code).toBe(EXIT.OK);
    expect(calls).toHaveLength(2);
    expect(new URL(calls[1] ?? "").searchParams.get("cursor")).toBe("c1");
  });
  it("history needs a subject and bounds the limit", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/predictions/churn/scores/history": { items: [], total: 0, nextCursor: null },
    });
    expect((await bv(["predictions", "history", "churn"], f)).code).toBe(EXIT.USAGE);
    expect(
      (await bv(["predictions", "history", "churn", "--subject", "u1", "--limit", "401"], f)).code,
    ).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
    expect(
      (await bv(["predictions", "history", "churn", "--subject", "u1", "--limit", "5"], f)).code,
    ).toBe(EXIT.OK);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("subject"), q.get("limit")]).toEqual(["u1", "5"]);
  });
});

describe("profiles changes settings --model (AJ-65)", () => {
  it("keeps the other models' rules, sets one and clears one", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/profiles/changes/settings": { models: { buy: { scoreDelta: 0.2 } } },
      "PUT /api/v1/profiles/changes/settings": { models: {} },
    });
    const set = (...x: string[]) => bv(["profiles", "changes", "settings", "set", ...x], f);
    expect((await set("--model", "churn", "--model-bands", "0.3,0.7")).code).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).toEqual({
      models: { buy: { scoreDelta: 0.2 }, churn: { bands: [0.3, 0.7] } },
    });
    expect((await set("--model", "buy", "--model-clear")).code).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).toEqual({ models: {} });
    for (const bad of [
      ["--model", "churn"],
      ["--model", "churn", "--model-bands", "0.7,0.3"],
      ["--model-bands", "0.3"],
      ["--model", "churn", "--model-delta", "0"],
    ])
      expect((await set(...bad)).code).toBe(EXIT.USAGE);
  });
});
