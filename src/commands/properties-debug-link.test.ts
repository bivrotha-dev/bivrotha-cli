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
type Call = { method: string; url: string; body?: unknown };
const calls: Call[] = [];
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
    text: async () =>
      JSON.stringify({ url: "https://shop.example/?bv_debug=t", token: "t", expiresAt: "x" }),
  };
}) as unknown as typeof fetch;
const out: string[] = [];
const io = { out: (s: string) => void out.push(s), err: () => undefined };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("properties debug-link (DX-27)", () => {
  it("posts to /properties/{id}/debug-links with the ttl and prints the link", async () => {
    expect(await bv(["properties", "debug-link", "p1", "--ttl-seconds", "900"])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toContain("/api/v1/properties/p1/debug-links");
    expect(calls[0]?.body).toEqual({ orgId: "o1", ttlSeconds: 900 });
    expect(out.join("")).toContain("bv_debug");
  });

  it("sends no ttl by default and refuses one out of range or without an id", async () => {
    calls.length = 0;
    expect(await bv(["properties", "debug-link", "p1"])).toBe(EXIT.OK);
    expect(calls[0]?.body).toEqual({ orgId: "o1" });
    expect(await bv(["properties", "debug-link", "p1", "--ttl-seconds", "5000"])).toBe(EXIT.USAGE);
    expect(await bv(["properties", "debug-link"])).toBe(EXIT.USAGE);
  });
});
