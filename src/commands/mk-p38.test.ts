import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

type Call = { method: string; path: string; query: Record<string, string>; body?: unknown };
function fakeFetch(reply: unknown = { ok: true }) {
  const calls: Call[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const u = new URL(url);
    calls.push({
      method: init?.method ?? "GET",
      path: u.pathname,
      query: Object.fromEntries(u.searchParams),
      body: init?.body ? JSON.parse(init.body) : undefined,
    });
    const text = JSON.stringify(reply);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const bv = (argv: string[], f: typeof fetch) => {
  const out: string[] = [];
  const err: string[] = [];
  return run(
    [...argv, "--token", "t"],
    { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  ).then((code) => ({ code, out: out.join(""), err: err.join("") }));
};

describe("campaign links (MK-57)", () => {
  it("creates, lists, reads, updates and archives a link", async () => {
    const { f, calls } = fakeFetch({ ref: "abc123XYZ" });
    expect(
      (
        await bv(
          [
            "links",
            "create",
            "giveaway",
            "g1",
            "--url",
            "https://x.test/",
            "--ref",
            "abc123XYZ",
            "--json",
          ],
          f,
        )
      ).code,
    ).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/links",
      body: {
        touchType: "giveaway",
        touchId: "g1",
        destinationUrl: "https://x.test/",
        ref: "abc123XYZ",
      },
    });
    await bv(["links", "list", "giveaway", "--archived", "--limit", "5", "--json"], f);
    expect(calls[1]).toMatchObject({
      method: "GET",
      path: "/api/v1/links",
      query: { touchType: "giveaway", archived: "true", limit: "5" },
    });
    await bv(["links", "get", "abc123XYZ", "--json"], f);
    expect(calls[2]).toMatchObject({ method: "GET", path: "/api/v1/links/abc123XYZ" });
    await bv(["links", "update", "abc123XYZ", "--expires", "never", "--json"], f);
    expect(calls[3]).toMatchObject({ method: "PATCH", body: { expiresAt: null } });
    await bv(["links", "archive", "abc123XYZ", "--json"], f);
    expect(calls[4]).toMatchObject({ method: "DELETE", path: "/api/v1/links/abc123XYZ" });
    expect((await bv(["links", "create", "giveaway"], f)).code).toBe(EXIT.USAGE);
    expect((await bv(["links", "update", "abc123XYZ"], f)).code).toBe(EXIT.USAGE);
    expect((await bv(["links", "nope"], f)).code).toBe(EXIT.USAGE);
  });
});
