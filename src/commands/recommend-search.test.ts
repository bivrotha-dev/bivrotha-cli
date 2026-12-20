import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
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
    text: async () => JSON.stringify({ recId: "r", items: [] }),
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

describe("search (RC-72, RC-Q10)", () => {
  it("posts the query, searchId, offset and weight to the edge recommend route", async () => {
    calls.length = 0;
    const argv = ["search", "acct-1", "--query", " trail shoe ", "--catalog", "shop"];
    expect(
      await bv([
        ...argv,
        "--search-id",
        "s-1",
        "--offset",
        "20",
        "--limit",
        "10",
        "--weight",
        "0.3",
      ]),
    ).toBe(EXIT.OK);
    const c = calls.at(-1);
    expect(c?.method).toBe("POST");
    expect(new URL(String(c?.url)).pathname).toBe("/v1/recommend");
    expect(c?.body).toEqual({
      subject: "acct-1",
      query: "trail shoe",
      catalog: "shop",
      searchId: "s-1",
      personalWeight: 0.3,
      offset: 20,
      limit: 10,
      purpose: "personalization",
    });
  });

  it("refuses a missing query, a bad number and a limit over 100 before any call", async () => {
    calls.length = 0;
    expect(await bv(["search", "acct-1", "--catalog", "shop"])).toBe(EXIT.USAGE);
    expect(
      await bv(["search", "acct-1", "--query", "x", "--catalog", "c", "--offset", "901"]),
    ).toBe(EXIT.USAGE);
    expect(await bv(["search", "acct-1", "--query", "x", "--catalog", "c", "--weight", "2"])).toBe(
      EXIT.USAGE,
    );
    expect(await bv(["search", "acct-1", "--query", "x", "--limit", "101"])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
    // no catalog: the edge defaults it
    expect(await bv(["search", "acct-1", "--query", "x"])).toBe(EXIT.OK);
    expect(calls).toHaveLength(1);
    expect(parseArgs(["search", "a"]).pos[1]).toBe("a");
  });
});
