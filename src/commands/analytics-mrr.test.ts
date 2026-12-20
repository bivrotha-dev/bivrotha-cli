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

/** Answers each "METHOD /path" with its queued responses in order (the last one repeats). */
function fakeFetch(routes: Record<string, [number, unknown][]>) {
  const calls: { method: string; url: string }[] = [];
  const f = async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url });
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
const rows = { at: "2026-12-19T00:00:00.000Z", by: "product", rows: [] };

describe("analytics mrr", () => {
  it("calls GET /analytics/mrr with the grouping, time, unit and property", async () => {
    const { f, calls } = fakeFetch({ "GET /api/v1/analytics/mrr": [[200, rows]] });
    const code = await bv(
      ["analytics", "mrr", "--by", "plan_id", "--at=2026-06-01", "--unit=group"].concat([
        "--property",
        "p1",
        "--json",
      ]),
      f,
    );
    expect(code).toBe(EXIT.OK);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("by"), q.get("at"), q.get("unit"), q.get("propertyId")]).toEqual([
      "plan_id",
      "2026-06-01",
      "group",
      "p1",
    ]);
  });

  it("refuses a grouping or unit it does not have", async () => {
    const { f, calls } = fakeFetch({});
    expect(await bv(["analytics", "mrr", "--by", "country"], f)).toBe(EXIT.USAGE);
    expect(await bv(["analytics", "mrr", "--unit=team"], f)).toBe(EXIT.USAGE);
    expect(calls).toEqual([]);
  });
});
