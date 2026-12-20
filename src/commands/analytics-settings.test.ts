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
  const calls: { method: string; url: string; body?: string }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, ...(init?.body ? { body: init.body } : {}) });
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
const settings = {
  groupMinCohort: 10,
  isDefault: true,
  tz: "UTC",
  weekStart: "monday",
  tzIsDefault: true,
};

describe("analytics settings", () => {
  it("get reads GET /analytics/settings", async () => {
    const { f, calls } = fakeFetch({ "GET /api/v1/analytics/settings": [[200, settings]] });
    expect(await bv(["analytics", "settings", "get", "--json"], f)).toBe(EXIT.OK);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /api/v1/analytics/settings",
    ]);
  });

  it("set sends only what the flags name", async () => {
    const { f, calls } = fakeFetch({ "PUT /api/v1/analytics/settings": [[200, settings]] });
    const code = await bv(
      ["analytics", "settings", "set", "--tz", "Europe/Berlin", "--week-start", "sunday", "--json"],
      f,
    );
    expect(code).toBe(EXIT.OK);
    const sent = JSON.parse(calls[0]?.body ?? "{}");
    expect(sent).toMatchObject({ tz: "Europe/Berlin", weekStart: "sunday" });
    expect(sent.groupMinCohort).toBeUndefined();
    const cohort = fakeFetch({ "PUT /api/v1/analytics/settings": [[200, settings]] });
    expect(await bv(["analytics", "settings", "set", "--min-cohort", "25"], cohort.f)).toBe(
      EXIT.OK,
    );
    expect(JSON.parse(cohort.calls[0]?.body ?? "{}").groupMinCohort).toBe(25);
  });

  it("refuses a cohort, week start or an empty set it does not take", async () => {
    const { f, calls } = fakeFetch({});
    expect(await bv(["analytics", "settings", "set", "--min-cohort", "1"], f)).toBe(EXIT.USAGE);
    expect(await bv(["analytics", "settings", "set", "--min-cohort", "x"], f)).toBe(EXIT.USAGE);
    expect(await bv(["analytics", "settings", "set", "--week-start", "friday"], f)).toBe(
      EXIT.USAGE,
    );
    expect(await bv(["analytics", "settings", "set"], f)).toBe(EXIT.USAGE);
    expect(await bv(["analytics", "settings", "put"], f)).toBe(EXIT.USAGE);
    expect(calls).toEqual([]);
  });
});
