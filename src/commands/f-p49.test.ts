import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { excludeList, excludeQuery } from "./events-exclude.ts";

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

describe("events exclude (MK-104)", () => {
  it("PATCHes one event with the aggregates named by --from", async () => {
    calls.length = 0;
    expect(await bv(["events", "exclude", "e1", "--from", "popularity,reputation"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.method).toBe("PATCH");
    expect(new URL(String(calls.at(-1)?.url)).pathname).toBe("/api/v1/events/e1");
    expect(calls.at(-1)?.body).toEqual({ excludeFrom: ["popularity", "reputation"] });
  });

  it("--clear puts the event back with an empty list", async () => {
    calls.length = 0;
    expect(await bv(["events", "exclude", "e1", "--clear"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).toEqual({ excludeFrom: [] });
  });

  it("the bulk form sends the selector as the query and --dry-run counts", async () => {
    calls.length = 0;
    const argv = ["events", "exclude", "--subject", "u1", "--since", "2026-12-01T00:00:00Z"];
    expect(
      await bv([...argv, "--until", "2026-12-02T00:00:00Z", "--from", "co_purchase", "--dry-run"]),
    ).toBe(EXIT.OK);
    const u = new URL(String(calls.at(-1)?.url));
    expect(u.pathname).toBe("/api/v1/events");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      subject: "u1",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-02T00:00:00Z",
      dryRun: "1",
    });
    expect(calls.at(-1)?.body).toEqual({ excludeFrom: ["co_purchase"] });
  });

  it("refuses an unknown aggregate, a missing list and a missing selector before any call", async () => {
    calls.length = 0;
    expect(() =>
      excludeList(parseArgs(["events", "exclude", "e1", "--from", "populairty"])),
    ).toThrow(/not an aggregate/);
    expect(() => excludeList(parseArgs(["events", "exclude", "e1"]))).toThrow();
    expect(() =>
      excludeList(parseArgs(["events", "exclude", "e1", "--clear", "--from", "popularity"])),
    ).toThrow();
    expect(excludeQuery(parseArgs(["events", "exclude", "--from", "popularity"]))).toEqual({});
    expect(await bv(["events", "exclude", "--from", "popularity"])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });
});

describe("recommend settings (MK-45)", () => {
  it("get reads and set merges the body with the org", async () => {
    calls.length = 0;
    expect(await bv(["recommend", "settings", "get"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.method).toBe("GET");
    expect(new URL(String(calls.at(-1)?.url)).pathname).toBe("/api/v1/recommend/settings");
    const data = '{"signalWeights":{"popularity":{"offer_made":10}}}';
    expect(await bv(["recommend", "settings", "set", "--data", data])).toBe(EXIT.OK);
    expect(calls.at(-1)?.method).toBe("PUT");
    expect(calls.at(-1)?.body).toEqual({
      signalWeights: { popularity: { offer_made: 10 } },
      orgId: "o1",
    });
  });

  it("set without a body and an unknown verb are usage errors that call nothing", async () => {
    calls.length = 0;
    expect(await bv(["recommend", "settings", "set"])).toBe(EXIT.USAGE);
    expect(await bv(["recommend", "settings", "nope"])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });
});
