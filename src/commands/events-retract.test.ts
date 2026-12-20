import { describe, expect, it } from "vitest";
import { run } from "../cli.ts";
import { retractIds } from "./events-retract.ts";

// MK-68, MK-67: `events retract` calls the edge's retract routes; `events send --revision` sends a revision.
const calls: { url: string; init: { method?: string; body?: string } }[] = [];
const deps = {
  env: {
    BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
    CI: "1",
    BIVROTHA_PROPERTY_ID: "p1",
    BIVROTHA_API_KEY: "bvk_x",
  },
  secrets: { kind: "memory" as const, get: () => undefined, set: () => {}, delete: () => {} },
  tty: false,
  fetch: (async (url: string, init: { method?: string; body?: string }) => {
    calls.push({ url, init });
    const body = { id: "e1", retracted: true };
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify(body),
      json: async () => body,
    };
  }) as unknown as typeof fetch,
};
const io = () => {
  const o: string[] = [];
  return { o, io: { out: (s: string) => void o.push(s), err: () => {} } };
};

describe("events retract", () => {
  it("sends DELETE with replacedBy and reason", async () => {
    calls.length = 0;
    const out = io();
    const argv = ["events", "retract", "e1", "--replaced-by", "e2", "--reason", "dup", "--json"];
    expect(await run(argv, out.io, deps)).toBe(0);
    expect(calls[0]?.init.method).toBe("DELETE");
    expect(calls[0]?.url).toContain("/v1/events/e1?");
    expect(calls[0]?.url).toContain("replacedBy=e2");
    expect(calls[0]?.url).toContain("reason=dup");
  });
  it("sends a list to the batch route", async () => {
    calls.length = 0;
    const out = io();
    expect(await run(["events", "retract", "--ids", "a, b", "--json"], out.io, deps)).toBe(0);
    expect(calls[0]?.url).toMatch(/\/v1\/events\/retract$/);
    expect(JSON.parse(calls[0]?.init.body ?? "{}")).toEqual({ ids: ["a", "b"] });
  });
  it("refuses a call with no id and a list over 100", async () => {
    const out = io();
    expect(await run(["events", "retract"], out.io, deps)).not.toBe(0);
    expect(() => retractIds(Array.from({ length: 101 }, (_, i) => `e${i}`).join(","))).toThrow(
      /up to 100/,
    );
  });
});

describe("events send --revision", () => {
  it("puts the revision on the envelope and needs --event-id", async () => {
    calls.length = 0;
    const out = io();
    const ok = ["events", "send", "purchase", "--event-id", "e1", "--revision", "2", "--json"];
    expect(await run(ok, out.io, deps)).toBe(0);
    expect(JSON.parse(calls[0]?.init.body ?? "{}").revision).toBe(2);
    expect(await run(["events", "send", "purchase", "--revision", "2"], out.io, deps)).not.toBe(0);
  });
});
