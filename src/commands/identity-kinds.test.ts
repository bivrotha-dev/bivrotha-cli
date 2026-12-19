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
    text: async () => JSON.stringify({ kinds: [{ name: "member_id", mayMerge: true }] }),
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

describe("identity kinds", () => {
  it("list, get, set and delete call /identity/kinds", async () => {
    calls.length = 0;
    expect(await bv(["identity", "kinds", "list"])).toBe(EXIT.OK);
    expect(await bv(["identity", "kinds", "get", "member_id"])).toBe(EXIT.OK);
    expect(await bv(["identity", "kinds", "get", "nope"])).toBe(EXIT.NOT_FOUND);
    expect(await bv(["identity", "kinds", "set", "chat_id", "--data", '{"mayMerge":true}'])).toBe(
      EXIT.OK,
    );
    expect(await bv(["identity", "kinds", "delete", "chat_id", "--force"])).toBe(EXIT.OK);
    expect(calls[0]?.url).toMatch(/\/api\/v1\/identity\/kinds/);
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.body).toEqual({ mayMerge: true, name: "chat_id" });
    const del = calls.find((c) => c.method === "DELETE");
    expect(del?.url).toMatch(/identity\/kinds\?.*name=chat_id/);
    expect(del?.url).toMatch(/force=1/);
  });
  it("a delete without a name is a usage error", async () => {
    const before = calls.length;
    expect(await bv(["identity", "kinds", "delete"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });
});
