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
    text: async () => JSON.stringify({ merges: [], nextCursor: null }),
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

describe("risk flags and relations (MK-102, MK-110)", () => {
  it("flags set, corroborate and clear send the state to the edge route", async () => {
    for (const [sub, state] of [
      ["set", "observed"],
      ["corroborate", "corroborated"],
      ["clear", "cleared"],
    ] as const) {
      calls.length = 0;
      const code = await bv(["profiles", "flags", sub, "account:u1", "third_party_fulfilment"]);
      expect(code).toBe(0);
      expect(calls[0]?.method).toBe("PUT");
      expect(new URL(calls[0]?.url ?? "").pathname).toBe(
        "/v1/profiles/account%3Au1/flags/third_party_fulfilment",
      );
      expect(calls[0]?.body).toEqual({ state });
    }
  });

  it("corroborate takes the confirming event, --all and a reason; the others refuse them", async () => {
    calls.length = 0;
    await bv([
      "profiles",
      "flags",
      "corroborate",
      "u1",
      "card_testing",
      "--event-id",
      "e-1",
      "--all",
      "--reason",
      "chargeback",
    ]);
    expect(calls[0]?.body).toEqual({
      state: "corroborated",
      corroboratedByEventId: "e-1",
      all: true,
      reason: "chargeback",
    });
    calls.length = 0;
    expect(await bv(["profiles", "flags", "set", "u1", "k", "--all"])).toBe(2);
    expect(await bv(["profiles", "flags", "set", "u1"])).toBe(2);
    expect(await bv(["profiles", "flags", "raise", "u1", "k"])).toBe(2);
    expect(calls).toHaveLength(0);
  });

  it("flags list reads the risk_flags section for the purpose security", async () => {
    calls.length = 0;
    expect(await bv(["profiles", "flags", "list", "account:u1"])).toBe(0);
    const u = new URL(calls[0]?.url ?? "");
    expect(calls[0]?.method).toBe("GET");
    expect(u.pathname).toBe("/v1/profiles/account%3Au1");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      include: "risk_flags",
      purpose: "security",
    });
  });

  it("profiles flag-keys is not swallowed by the profile command", async () => {
    calls.length = 0;
    expect(await bv(["profiles", "flag-keys", "list"])).toBe(0);
    expect(new URL(calls[0]?.url ?? "").pathname).toMatch(/\/profiles\/flag-keys$/);
  });

  it("relations put sends a, b, kind, source and expiresAt", async () => {
    calls.length = 0;
    await bv([
      "identity",
      "relations",
      "put",
      "account:x",
      "account:y",
      "--kind",
      "same_payment",
      "--source",
      "checkout",
      "--expires-at",
      "2027-01-01T00:00:00Z",
    ]);
    expect(calls[0]?.method).toBe("PUT");
    expect(calls[0]?.body).toEqual({
      a: "account:x",
      b: "account:y",
      kind: "same_payment",
      source: "checkout",
      expiresAt: "2027-01-01T00:00:00Z",
    });
    expect(await bv(["identity", "relations", "put", "x", "y"])).toBe(2);
  });

  it("relations list pages and delete names the pair", async () => {
    calls.length = 0;
    await bv([
      "identity",
      "relations",
      "list",
      "--subject",
      "u1",
      "--limit",
      "50",
      "--cursor",
      "c1",
    ]);
    expect(Object.fromEntries(new URL(calls[0]?.url ?? "").searchParams)).toMatchObject({
      purpose: "security",
      subject: "u1",
      limit: "50",
      cursor: "c1",
    });
    calls.length = 0;
    await bv(["identity", "relations", "delete", "x", "y", "--kind", "same_payment"]);
    expect(calls[0]?.method).toBe("DELETE");
    expect(Object.fromEntries(new URL(calls[0]?.url ?? "").searchParams)).toMatchObject({
      a: "x",
      b: "y",
      kind: "same_payment",
    });
  });
});
