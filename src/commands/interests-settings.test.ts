import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { interestAttributes } from "../resources/properties.ts";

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

/** Records every call and answers each with the queued JSON. */
function fakeFetch(answer: unknown = {}) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const f = (async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      method: init?.method ?? "GET",
      path: new URL(url).pathname,
      body: init?.body ? JSON.parse(init.body) : undefined,
    });
    const text = JSON.stringify(answer);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  }) as unknown as typeof fetch;
  return { f, calls };
}

const bv = (argv: string[], f: typeof fetch) =>
  run(
    [...argv, "--token", "t", "--json"],
    { out: () => undefined, err: () => undefined },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  );

describe("interests settings", () => {
  it("get reads the settings", async () => {
    const { f, calls } = fakeFetch({ eventWeights: {} });
    expect(await bv(["interests", "settings", "get"], f)).toBe(EXIT.OK);
    expect(calls).toMatchObject([{ method: "GET", path: "/api/v1/interests/settings" }]);
  });

  it("set sends the flags as a merge-patch", async () => {
    const { f, calls } = fakeFetch({});
    const argv = [
      "interests",
      "settings",
      "set",
      "--event-weights",
      "item_viewed=1,offer_made=5,item_saved=null",
      "--half-life",
      "brand=120,category=60",
      "--default-half-life",
      "45",
      "--purchase-events",
      "purchase,order_completed",
    ];
    expect(await bv(argv, f)).toBe(EXIT.OK);
    expect(calls).toMatchObject([
      {
        method: "PUT",
        path: "/api/v1/interests/settings",
        body: {
          eventWeights: { item_viewed: 1, offer_made: 5, item_saved: null },
          halfLifeDays: { brand: 120, category: 60 },
          defaultPrivateHalfLifeDays: 45,
          purchaseEvents: ["purchase", "order_completed"],
        },
      },
    ]);
  });

  it("set with nothing to set, or a bad pair, is a usage error", async () => {
    const { f, calls } = fakeFetch({});
    expect(await bv(["interests", "settings", "set"], f)).toBe(EXIT.USAGE);
    expect(await bv(["interests", "settings", "set", "--event-weights", "offer_made"], f)).toBe(
      EXIT.USAGE,
    );
    expect(await bv(["interests", "settings", "set", "--half-life", "brand=x"], f)).toBe(
      EXIT.USAGE,
    );
    expect(calls).toEqual([]);
  });
});

describe("profile change rules flags", () => {
  it("send interestRules, scoreDeltas and kindsDisabled", async () => {
    const { f, calls } = fakeFetch({});
    const argv = [
      "profiles",
      "changes",
      "settings",
      "set",
      "--interest-rules",
      "private/size/=never,private/brand/=0.3",
      "--score-deltas",
      "churn=0.05",
      "--kinds-disabled",
      "interest_dropped",
    ];
    expect(await bv(argv, f)).toBe(EXIT.OK);
    expect(calls).toMatchObject([
      {
        method: "PUT",
        path: "/api/v1/profiles/changes/settings",
        body: {
          interestRules: [
            { prefix: "private/size/", threshold: null },
            { prefix: "private/brand/", threshold: 0.3 },
          ],
          scoreDeltas: { churn: 0.05 },
          kindsDisabled: ["interest_dropped"],
        },
      },
    ]);
    expect(await bv([...argv.slice(0, 4), "--interest-rules", "private/size/=2"], f)).toBe(
      EXIT.USAGE,
    );
  });
});

describe("properties --interest-attributes", () => {
  it("reads a JSON list, hands back to the org with default, refuses anything else", () => {
    expect(interestAttributes('[{"attribute":"era"}]')).toEqual([{ attribute: "era" }]);
    expect(interestAttributes("default")).toBeNull();
    expect(() => interestAttributes("{}")).toThrow();
    expect(() => interestAttributes("nope")).toThrow();
  });
});
