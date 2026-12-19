import { describe, expect, it } from "vitest";
import { run } from "../cli.ts";

// EV-15, EV-17, EV-18: the CLI sends a dedupe key, prints what a retry or a changed body means, and
// derives the same deterministic id as every SDK.
const deps = (f: typeof fetch) => ({
  env: {
    BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
    CI: "1",
    BIVROTHA_PROPERTY_ID: "p1",
    BIVROTHA_API_KEY: "bvk_x",
  },
  secrets: { kind: "memory" as const, get: () => undefined, set: () => {}, delete: () => {} },
  tty: false,
  fetch: f,
});
const io = () => {
  const o: string[] = [];
  const e: string[] = [];
  return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
};
const reply = (body: unknown) =>
  ({
    ok: true,
    status: 202,
    headers: { get: () => "application/json" },
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as unknown;

describe("events id", () => {
  it("prints the id every SDK derives from the same parts", async () => {
    const out = io();
    const f = (async () => reply({})) as unknown as typeof fetch;
    const argv = ["events", "id", "orders", "shop-1", "o-1", "--json"];
    expect(await run(argv, out.io, deps(f))).toBe(0);
    expect(JSON.parse(out.o.join(""))).toEqual({ eventId: "d72073ef-d70a-5982-b204-85f530e3f834" });
  });
  it("needs a namespace", async () => {
    const out = io();
    const f = (async () => reply({})) as unknown as typeof fetch;
    expect(await run(["events", "id"], out.io, deps(f))).not.toBe(0);
  });
});

describe("events send --dedupe-key", () => {
  it("puts the key and the id in the envelope and says when the send was a replay", async () => {
    const bodies: Record<string, unknown>[] = [];
    const f = (async (_u: string, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}"));
      return reply({ accepted: 0, duplicate: 1, replayed: true, payloadMismatches: 1, events: [] });
    }) as unknown as typeof fetch;
    const out = io();
    const argv = ["events", "send", "purchase", "--dedupe-key", "order:o-1", "--event-id"];
    argv.push("0190f3f0-0000-7000-8000-000000000001", "--subject", "s1", "--json");
    expect(await run(argv, out.io, deps(f))).toBe(0);
    expect(bodies[0]).toMatchObject({
      eventId: "0190f3f0-0000-7000-8000-000000000001",
      dedupeKey: "order:o-1",
    });
    const err = out.e.join("");
    expect(err).toContain("replayed: true");
    expect(err).toContain("1 duplicate(s) carry a different body");
  });
  it("sends no dedupeKey unless asked", async () => {
    const bodies: Record<string, unknown>[] = [];
    const f = (async (_u: string, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}"));
      return reply({ accepted: 1, replayed: false, events: [] });
    }) as unknown as typeof fetch;
    const out = io();
    await run(["events", "send", "purchase", "--subject", "s1", "--json"], out.io, deps(f));
    expect("dedupeKey" in (bodies[0] ?? {})).toBe(false);
    expect(out.e.join("")).not.toContain("replayed");
  });
});
