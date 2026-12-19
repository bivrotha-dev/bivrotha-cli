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

describe("consent sensitive-terms", () => {
  it("reads the list, pinned to a version when asked", async () => {
    expect(await bv(["consent", "sensitive-terms"])).toBe(EXIT.OK);
    expect(await bv(["consent", "sensitive-terms", "--list-version", "2"])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toMatch(/\/api\/v1\/consent\/sensitive-terms(\?orgId=[^&]*)?$/);
    expect(calls[1]?.url).toMatch(/\/api\/v1\/consent\/sensitive-terms\?.*version=2/);
  });
  it("check posts the attributes with the event and locale", async () => {
    const data = '{"title":"Kids bike"}';
    const argv = ["consent", "sensitive-terms", "check", "--event", "listing_view"];
    expect(await bv([...argv, "--locale", "de-AT", "--data", data])).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.method).toBe("POST");
    expect(c?.url).toMatch(/\/api\/v1\/events\/sensitivity-check/);
    expect(c?.body).toEqual({
      eventName: "listing_view",
      locale: "de-AT",
      attributes: { title: "Kids bike" },
    });
  });
  it("an unknown sub-command is a usage error and calls nothing", async () => {
    const before = calls.length;
    expect(await bv(["consent", "sensitive-terms", "list"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });
});
