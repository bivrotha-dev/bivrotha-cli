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

describe("profile traits and panel (PF-12, PF-16)", () => {
  it("history lists a person's trait changes, optionally of one key", async () => {
    expect(await bv(["profile", "traits", "history", "u1", "--key", "plan", "--limit", "5"])).toBe(
      EXIT.OK,
    );
    const c = calls.at(-1);
    expect(c?.method).toBe("GET");
    expect(c?.url).toMatch(/\/api\/v1\/profiles\/traits\/history\?/);
    expect(c?.url).toMatch(/subject=u1/);
    expect(c?.url).toMatch(/key=plan/);
    expect(c?.url).toMatch(/limit=5/);
  });
  it("remove deletes one key; a missing key or sub-command is a usage error", async () => {
    expect(await bv(["profile", "traits", "remove", "u1", "store_count"])).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.method).toBe("DELETE");
    expect(c?.url).toMatch(/\/api\/v1\/profiles\/traits\?.*key=store_count/);
    const before = calls.length;
    expect(await bv(["profile", "traits", "remove", "u1"])).toBe(EXIT.USAGE);
    expect(await bv(["profile", "traits", "drop", "u1"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });
  it("get --panel asks the panel route with the layout flags", async () => {
    expect(
      await bv([
        "profile",
        "get",
        "u1",
        "--panel",
        "--include",
        "computed",
        "--traits",
        "plan",
        "--top",
        "3",
      ]),
    ).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.url).toMatch(/\/api\/v1\/profiles\/panel\?/);
    expect(c?.url).toMatch(/include=computed/);
    expect(c?.url).toMatch(/traits=plan/);
    expect(c?.url).toMatch(/top=3/);
  });
});
