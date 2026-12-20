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
    text: async () => JSON.stringify({ changed: true }),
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
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env,
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("group subject, token and policy (MK-7, MK-8)", () => {
  it("reads one person at a group, and writes and clears the traits the group keeps", async () => {
    calls.length = 0;
    expect(await bv(["group", "subject", "store-a", "b1", "--purpose", "analytics"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.method).toBe("GET");
    expect(calls.at(-1)?.url).toContain("/v1/groups/store-a/subjects/b1");
    expect(calls.at(-1)?.url).toContain("purpose=analytics");
    expect(
      await bv(["group", "subject", "store-a", "b1", "set", "--data", '{"tier":"gold"}']),
    ).toBe(EXIT.OK);
    expect(calls.at(-1)).toMatchObject({ method: "PUT", body: { traits: { tier: "gold" } } });
    expect(await bv(["group", "subject", "store-a", "b1", "clear"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.method).toBe("DELETE");
    expect(await bv(["group", "subject", "store-a"])).not.toBe(EXIT.OK);
  });

  it("mints a token for one group with its scopes and ttl", async () => {
    calls.length = 0;
    expect(
      await bv([
        "group",
        "token",
        "store-a",
        "--scopes",
        "group:relationship,group:analytics",
        "--ttl",
        "900",
      ]),
    ).toBe(EXIT.OK);
    expect(calls.at(-1)).toMatchObject({
      method: "POST",
      body: {
        group: "store-a",
        scopes: ["group:relationship", "group:analytics"],
        ttlSeconds: 900,
      },
    });
    expect(await bv(["group", "token", "store-a"])).not.toBe(EXIT.OK);
    expect(
      await bv(["group", "token", "store-a", "--scopes", "group:read", "--ttl", "5"]),
    ).not.toBe(EXIT.OK);
  });

  it("gets and sets the org policy through the group-token-policy resource", async () => {
    calls.length = 0;
    expect(await bv(["group", "policy", "get"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.method).toBe("GET");
    expect(calls.at(-1)?.url).toContain("/group-tokens/policy");
    expect(await bv(["group", "policy", "set", "--data", '{"enabled":true,"minCount":10}'])).toBe(
      EXIT.OK,
    );
    expect(calls.at(-1)).toMatchObject({ method: "PUT", body: { enabled: true, minCount: 10 } });
    expect(await bv(["group", "policy", "drop"])).not.toBe(EXIT.OK);
  });
});
