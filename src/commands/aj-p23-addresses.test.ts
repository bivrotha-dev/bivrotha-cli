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
    text: async () => JSON.stringify({ items: [] }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
    secrets: mem(),
    tty: false,
    fetch: f,
  });

const P = "0193a5e0-0000-7000-8000-000000000001";

describe("profiles addresses (AJ-48)", () => {
  it("lists a person's addresses", async () => {
    calls.length = 0;
    expect(await bv(["profiles", "addresses", P])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("GET");
    expect(new URL(calls[0]?.url ?? "").pathname).toBe(`/api/v1/profiles/${P}/addresses`);
  });

  it("sets and removes a chat handle", async () => {
    calls.length = 0;
    expect(await bv(["profiles", "addresses", P, "set", "telegram", "5550142"])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("PUT");
    expect(calls[0]?.body).toEqual({ kind: "chat_handle", network: "telegram", id: "5550142" });
    expect(await bv(["profiles", "addresses", P, "remove", "telegram"])).toBe(EXIT.OK);
    expect(calls[1]?.method).toBe("DELETE");
    expect(new URL(calls[1]?.url ?? "").pathname).toBe(
      `/api/v1/profiles/${P}/addresses/chat_handle/telegram`,
    );
  });

  it("refuses a set without a network and an id, and an unknown word", async () => {
    calls.length = 0;
    expect(await bv(["profiles", "addresses", P, "set", "telegram"])).toBe(EXIT.USAGE);
    expect(await bv(["profiles", "addresses", P, "frobnicate"])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });
});
