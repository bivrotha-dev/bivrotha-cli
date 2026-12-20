import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";

// `recommend --links` (RC-91): true or JSON, sent as the body's `links`.
function fakeFetch() {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const f = async (url: string, init?: { body?: string }) => {
    calls.push({
      path: url.replace(/^https?:\/\/[^/]+/, ""),
      body: JSON.parse(init?.body ?? "{}"),
    });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify({ items: [] }),
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const bv = (argv: string[], f: typeof fetch) =>
  run(
    [...argv, "--json", "--token", "t"],
    { out: () => {}, err: () => {} },
    {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_PROPERTY_ID: "p1",
        BIVROTHA_API_KEY: "bvk_x",
      },
      secrets: { kind: "memory", get: () => undefined, set: () => {}, delete: () => {} },
      tty: false,
      fetch: f,
    },
  );

describe("recommend --links", () => {
  it("sends true and an options object", async () => {
    const a = fakeFetch();
    expect(await bv(["recommend", "u1", "--slot", "digest", "--links", "true"], a.f)).toBe(EXIT.OK);
    expect(a.calls[0]?.body).toMatchObject({ slot: "digest", links: true });
    const b = fakeFetch();
    const opts = '{"onUnavailable":"original","ttlDays":14}';
    expect(await bv(["recommend", "u1", "--slot", "digest", "--links", opts], b.f)).toBe(EXIT.OK);
    expect(b.calls[0]?.body.links).toEqual({ onUnavailable: "original", ttlDays: 14 });
  });

  it("refuses unreadable JSON without a request", async () => {
    const a = fakeFetch();
    expect(await bv(["recommend", "u1", "--slot", "s", "--links", "{nope"], a.f)).toBe(EXIT.USAGE);
    expect(a.calls).toHaveLength(0);
  });
});
