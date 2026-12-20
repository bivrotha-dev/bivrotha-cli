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

/** Answers every GET with `{items: []}` and records the url. */
function fakeFetch() {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify({ items: [], nextCursor: null }),
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const out = () => ({ out: () => {}, err: () => {} });
const deps = {
  env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
  secrets: mem(),
  tty: false,
};

describe("aspects: what the platform computes (PF-44, PF-Q10)", () => {
  it("list --computed and --auto send the filters", async () => {
    const { f, calls } = fakeFetch();
    const argv = [
      "aspects",
      "list",
      "--computed",
      "rule,event",
      "--auto",
      "--json",
      "--token",
      "t",
    ];
    expect(await run(argv, out(), { ...deps, fetch: f })).toBe(EXIT.OK);
    const q = new URL(calls[0] ?? "").searchParams;
    expect(q.get("computed")).toBe("rule,event");
    expect(q.get("filled")).toBe("auto");
  });

  it("folds reads GET /aspects/folds", async () => {
    const { f, calls } = fakeFetch();
    expect(
      await run(["aspects", "folds", "--json", "--token", "t"], out(), { ...deps, fetch: f }),
    ).toBe(EXIT.OK);
    expect(new URL(calls[0] ?? "").pathname).toBe("/api/v1/aspects/folds");
  });
});
