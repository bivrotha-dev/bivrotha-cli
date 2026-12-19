import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { evaluationTable } from "./lookup.ts";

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

/** Answers each "METHOD /path" with its queued responses in order (the last one repeats). */
function fakeFetch(routes: Record<string, [number, unknown][]>) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
    const queue = routes[`${method} ${new URL(url).pathname}`] ?? [];
    const [status, body] = (queue.length > 1 ? queue.shift() : queue[0]) ?? [
      404,
      { error: "not_found" },
    ];
    const text = JSON.stringify(body);
    return {
      ok: status < 300,
      status,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const io = () => {
  const o: string[] = [];
  const e: string[] = [];
  return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
};
const deps = {
  env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
  secrets: mem(),
  tty: false,
};
const bv = (argv: string[], f: typeof fetch, out = io()) =>
  run([...argv, "--token", "t"], out.io, { ...deps, fetch: f });

const metrics = (hit: number, brand: number) => ({
  hitRate: hit,
  mrr: hit / 2,
  attributeHitRate: { brand, category: 0.5 },
  coverage: 0.25,
  ownerTop10Share: 0.4,
  ownerGini: 0.3,
  novelty: 6.5,
});
const done = {
  id: "e1",
  status: "done",
  error: null,
  result: {
    candidate: metrics(0.02, 0.4),
    baseline: metrics(0.01, 0.2),
    users: 120,
    interactions: 900,
  },
};

describe("recommend evaluate", () => {
  it("posts the slot, the config file, days and k, and prints the queued evaluation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-eval-"));
    const file = join(dir, "config.json");
    writeFileSync(file, JSON.stringify({ rules: { boost: [{ field: "brand", value: "acme" }] } }));
    const { f, calls } = fakeFetch({
      "POST /api/v1/recommend/evaluations": [[202, { id: "e1", status: "queued" }]],
    });
    const o = io();
    const code = await bv(
      [
        "recommend",
        "evaluate",
        "--slot",
        "home",
        "--config",
        file,
        "--days=30",
        "--k",
        "5",
        "--json",
      ],
      f,
      o,
    );
    expect(code).toBe(EXIT.OK);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({
      slot: "home",
      config: { rules: { boost: [{ field: "brand", value: "acme" }] } },
      days: 30,
      k: 5,
    });
    expect(JSON.parse(o.o.join(""))).toMatchObject({ id: "e1", status: "queued" });
  });

  it("--wait polls until done and prints the two columns", async () => {
    const { f, calls } = fakeFetch({
      "POST /api/v1/recommend/evaluations": [[202, { id: "e1", status: "queued" }]],
      "GET /api/v1/recommend/evaluations/e1": [
        [200, { id: "e1", status: "queued" }],
        [200, { id: "e1", status: "running" }],
        [200, done],
      ],
    });
    const o = io();
    const code = await bv(
      ["recommend", "evaluate", "--slot", "home", "--wait", "--interval", "0.001"],
      f,
      o,
    );
    expect(code).toBe(EXIT.OK);
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET", "GET", "GET"]);
    const text = o.o.join("");
    expect(text).toContain("candidate  current");
    expect(text).toMatch(/hit rate\s+0\.020\s+0\.010/);
    expect(text).toMatch(/brand hit rate\s+0\.400\s+0\.200/);
    expect(text).toContain("120 people, 900 interactions replayed");
  });

  it("--wait exits 1 for a failed evaluation", async () => {
    const { f } = fakeFetch({
      "POST /api/v1/recommend/evaluations": [[202, { id: "e1", status: "queued" }]],
      "GET /api/v1/recommend/evaluations/e1": [
        [200, { id: "e1", status: "failed", error: "timed_out", result: null }],
      ],
    });
    const o = io();
    expect(await bv(["recommend", "evaluate", "--slot", "home", "--wait"], f, o)).toBe(EXIT.ERROR);
    expect(o.e.join("")).toContain("evaluation e1 failed: timed_out");
  });

  it("needs a slot or a config, and passes the API's 409 through", async () => {
    const { f } = fakeFetch({
      "POST /api/v1/recommend/evaluations": [
        [409, { error: "evaluation_running", message: "an evaluation is already running" }],
      ],
    });
    expect(await bv(["recommend", "evaluate"], f)).toBe(EXIT.USAGE);
    expect(await bv(["recommend", "evaluate", "--slot", "home"], f)).not.toBe(EXIT.OK);
  });

  it("renders n/a for a missing number", () => {
    const r = {
      candidate: { ...metrics(0, 0), mrr: null },
      baseline: metrics(0, 0),
      users: 1,
      interactions: 2,
    };
    expect(evaluationTable(r)).toMatch(/MRR\s+n\/a\s+0\.000/);
  });
});
