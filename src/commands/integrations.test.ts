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
    text: async () => JSON.stringify({ verified: false }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" };
const ORG = "0193f0c2-7c1a-7d4e-9a51-3f2b8f0d1e22";
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });

describe("integrations verify", () => {
  it("posts the org and the source to the verify route", async () => {
    expect(await bv(["integrations", "verify", "example-product", "--org", ORG, "--source", "acme"])).toBe(
      EXIT.OK,
    );
    const c = calls.at(-1);
    expect(c?.method).toBe("POST");
    expect(c?.url).toMatch(/\/api\/v1\/integrations\/example-product\/verify/);
    expect(c?.body).toEqual({ orgId: ORG, sourceKey: "acme" });
  });
  it("the source is optional", async () => {
    expect(await bv(["integrations", "verify", "atlas", "--org", ORG])).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).toEqual({ orgId: ORG });
  });
  it("needs an id and an org, and calls nothing without them", async () => {
    const before = calls.length;
    expect(await bv(["integrations", "verify", "--org", ORG])).toBe(EXIT.USAGE);
    expect(await bv(["integrations", "verify", "atlas"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });
});
