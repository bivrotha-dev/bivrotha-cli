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
const calls: { method: string; url: string; body?: unknown }[] = [];
const f = (async (url: string, init?: { method?: string; body?: string }) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    ...(init?.body ? { body: JSON.parse(init.body) } : {}),
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ tombstoned: true }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
};
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });

describe("consent tombstone", () => {
  it("get and lift call the management API; lift sends the reason", async () => {
    expect(await bv(["consent", "tombstone", "get", "u 1"])).toBe(EXIT.OK);
    expect(await bv(["consent", "tombstone", "lift", "u1", "--reason", "signed up again"])).toBe(
      EXIT.OK,
    );
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toMatch(/\/api\/v1\/consent\/tombstones\?.*subject=u(\+|%20)1/);
    expect(calls[1]?.method).toBe("DELETE");
    expect(calls[1]?.url).toMatch(/\/api\/v1\/consent\/tombstones\?.*subject=u1/);
    expect(calls[1]?.body).toEqual({ reason: "signed up again" });
  });
  it("lift without a reason is a usage error and calls nothing", async () => {
    const before = calls.length;
    expect(await bv(["consent", "tombstone", "lift", "u1"])).toBe(EXIT.USAGE);
    expect(await bv(["consent", "tombstone", "drop", "u1"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });
  it("every other consent sub-command still goes to the edge", async () => {
    expect(await bv(["consent", "get", "u1"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.url).toMatch(/\/v1\/consent\/u1$/);
  });
});
