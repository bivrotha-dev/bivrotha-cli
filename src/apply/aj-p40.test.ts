import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

const live = {
  channelRules: [{ channel: "Community", when: { referrerHost: ["example-chat.com"] } }],
  codeParams: ["ref", "promo"],
  updatedAt: null,
};

function fake() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    org: "o1",
    props: new Map(),
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      return method === "GET" ? live : null;
    },
  };
  return { ctx, calls };
}
const a = adapters.attributionSettings;

describe("attributionSettings (AJ-98)", () => {
  it("a file that names the stored values is in sync, a partial file is too only at the defaults", async () => {
    const { ctx } = fake();
    const rows = await a.list(ctx, []);
    const same = { name: "default", ...live } as Item;
    expect(plan({ attributionSettings: [same] }, { attributionSettings: rows })).toEqual([]);
    const other = { name: "default", codeParams: ["ref"] } as Item;
    expect(
      plan({ attributionSettings: [other] }, { attributionSettings: rows }).map((c) => c.op),
    ).toEqual(["update"]);
  });

  it("PUT sends what the file names and the defaults for the rest", async () => {
    const { ctx, calls } = fake();
    await a.update(ctx, { name: "default", codeParams: ["via"] } as Item, {} as Item);
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.path).toBe("analytics/attribution/settings?orgId=o1");
    expect(put?.body).toEqual({ channelRules: [], codeParams: ["via"] });
  });

  it("refuses what the API would", () => {
    const bad = (raw: Record<string, unknown>) => () => a.check?.(raw);
    expect(bad({ channelRules: [{ channel: "X", when: {} }] })).toThrow(/when needs/);
    expect(bad({ channelRules: [{ channel: "X", when: { nope: ["a"] } }] })).toThrow(
      /unknown field nope/,
    );
    expect(bad({ channelRules: [{ channel: "X", when: { code: "some" } }] })).toThrow(/when.code/);
    expect(bad({ channelRules: [{ when: { code: "any" } }] })).toThrow(/channel, when/);
    expect(
      bad({
        channelRules: Array.from({ length: 51 }, () => ({ channel: "X", when: { code: "any" } })),
      }),
    ).toThrow(/50/);
    expect(bad({ codeParams: ["a b"] })).toThrow(/codeParams/);
    expect(bad({ codeParams: [] })).toThrow(/codeParams/);
    expect(
      bad({
        channelRules: [{ channel: "X", when: { code: "any", source: ["a"] } }],
        codeParams: ["ref"],
      }),
    ).not.toThrow();
  });
});
