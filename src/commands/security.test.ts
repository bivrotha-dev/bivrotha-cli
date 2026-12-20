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
const calls: { method: string; url: string; body?: string }[] = [];
const f = (async (url: string, init?: { method?: string; body?: string }) => {
  calls.push({ method: init?.method ?? "GET", url, ...(init?.body ? { body: init.body } : {}) });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ status: "none" }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" };
const org = "11111111-1111-4111-8111-111111111111";
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", org], io, {
    env,
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("security vault-key", () => {
  it("shows, sets, revokes and releases through /security/vault-key", async () => {
    expect(await bv(["security", "vault-key"])).toBe(EXIT.OK);
    expect(
      await bv([
        "security",
        "vault-key",
        "set",
        "--data",
        '{"wrapUrl":"https://k.example/w","unwrapUrl":"https://k.example/u","credential":"tok_abcdef0123456789"}',
      ]),
    ).toBe(EXIT.OK);
    expect(await bv(["security", "vault-key", "revoke"])).toBe(EXIT.OK);
    expect(await bv(["security", "vault-key", "revoke", "--release"])).toBe(EXIT.OK);
    expect(calls.map((c) => c.method)).toEqual(["GET", "PUT", "DELETE", "DELETE"]);
    expect(calls.every((c) => c.url.includes("/api/v1/security/vault-key"))).toBe(true);
    expect(JSON.parse(calls[1]?.body ?? "{}")).toMatchObject({
      orgId: org,
      wrapUrl: "https://k.example/w",
    });
    expect(calls[2]?.url).not.toContain("release");
    expect(calls[3]?.url).toContain("release=true");
  });
  it("a missing body or an unknown word is a usage error and calls nothing", async () => {
    const before = calls.length;
    expect(await bv(["security", "vault-key", "set"])).toBe(EXIT.USAGE);
    expect(await bv(["security", "vault-key", "drop"])).toBe(EXIT.USAGE);
    expect(await bv(["security", "nope"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });
});
