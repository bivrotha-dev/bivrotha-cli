import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";

// `recommend --explain` and `--why-not` (RC-76): sent as the body's `explain` and `whyNot`.
function fakeFetch() {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const f = async (url: string, init?: { body?: string }) => {
    calls.push({
      path: url.replace(/^https?:\/\/[^/]+/, ""),
      body: JSON.parse(init?.body ?? "{}"),
    });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify({ items: [] }),
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const bv = (argv: string[], f: typeof fetch) =>
  run(
    [...argv, "--json", "--token", "t"],
    { out: () => {}, err: () => {} },
    {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_PROPERTY_ID: "p1",
        BIVROTHA_API_KEY: "bvk_x",
      },
      secrets: { kind: "memory", get: () => undefined, set: () => {}, delete: () => {} },
      tty: false,
      fetch: f,
    },
  );

describe("recommend --explain and --why-not", () => {
  it("sends explain true and the ids as a list", async () => {
    const a = fakeFetch();
    const argv = [
      ...["recommend", "acct-1", "--slot", "home", "--explain"],
      ...["--why-not", "sku-2, ghost,"],
    ];
    expect(await bv(argv, a.f)).toBe(EXIT.OK);
    expect(a.calls[0]?.path).toBe("/v1/recommend");
    expect(a.calls[0]?.body).toMatchObject({
      slot: "home",
      explain: true,
      whyNot: ["sku-2", "ghost"],
    });
  });

  it("sends nothing of the kind unless asked", async () => {
    const a = fakeFetch();
    expect(await bv(["recommend", "acct-1", "--slot", "home"], a.f)).toBe(EXIT.OK);
    expect(a.calls[0]?.body).not.toHaveProperty("explain");
    expect(a.calls[0]?.body).not.toHaveProperty("whyNot");
  });

  it("refuses more than 100 ids without a request", async () => {
    const a = fakeFetch();
    const ids = Array.from({ length: 101 }, (_, i) => `s${i}`).join(",");
    expect(await bv(["recommend", "acct-1", "--slot", "home", "--why-not", ids], a.f)).toBe(
      EXIT.USAGE,
    );
    expect(a.calls).toHaveLength(0);
  });
});
