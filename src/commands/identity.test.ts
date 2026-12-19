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
const calls: { method: string; url: string }[] = [];
const f = (async (url: string, init?: { method?: string }) => {
  calls.push({ method: init?.method ?? "GET", url });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ removed: true }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });

describe("identity contacts", () => {
  it("lists a subject's contacts and removes one by id", async () => {
    expect(await bv(["identity", "contacts", "u 1"])).toBe(EXIT.OK);
    expect(await bv(["identity", "contacts", "remove", "u1", "bvt1.1.1.9f2c"])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toMatch(/\/api\/v1\/identity\/contacts\?.*subject=u(\+|%20)1/);
    expect(calls[1]?.method).toBe("DELETE");
    expect(calls[1]?.url).toMatch(/\/api\/v1\/identity\/contacts\/bvt1\.1\.1\.9f2c\?.*subject=u1/);
  });
  it("a missing subject or id is a usage error and calls nothing", async () => {
    const before = calls.length;
    expect(await bv(["identity", "contacts"])).toBe(EXIT.USAGE);
    expect(await bv(["identity", "contacts", "remove", "u1"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });
});
