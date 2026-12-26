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

const fake = () => {
  const urls: string[] = [];
  const f = async (url: string) => {
    urls.push(url);
    const text = JSON.stringify({ days: 30, profiles: { total: 0 } });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, urls };
};

const bv = (argv: string[], f: typeof fetch) =>
  run(
    [...argv, "--token", "t"],
    { out: () => {}, err: () => {} },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  );

describe("network size and statement", () => {
  it("reads the two routes", async () => {
    const { f, urls } = fake();
    expect(await bv(["network", "size", "--json"], f)).toBe(EXIT.OK);
    expect(await bv(["network", "statement", "--subject", "u1", "--json"], f)).toBe(EXIT.OK);
    const [size, statement] = urls.map((u) => new URL(u));
    expect(size?.pathname).toBe("/api/v1/network/size");
    expect([statement?.pathname, statement?.searchParams.get("subject")]).toEqual([
      "/api/v1/network/statement",
      "u1",
    ]);
  });

  it("asks for a subject", async () => {
    const { f, urls } = fake();
    expect(await bv(["network", "statement"], f)).toBe(EXIT.USAGE);
    expect(urls).toEqual([]);
  });
});
