import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

describe("campaign links, codes and exposure (MK-57, MK-59, MK-60)", () => {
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

  it("sets, reads, lists and deletes a code", async () => {
    const { f, calls } = fakeFetch({ codes: [] });
    await bv(
      [
        "attribution",
        "codes",
        "set",
        "STREAM10",
        "creator",
        "cr_7",
        "--expires",
        "never",
        "--json",
      ],
      f,
    );
    expect(calls[0]).toMatchObject({
      method: "PUT",
      path: "/api/v1/analytics/attribution/codes",
      body: { code: "STREAM10", touchType: "creator", touchId: "cr_7", expiresAt: null },
    });
    await bv(["attribution", "codes", "get", "STREAM10", "--json"], f);
    expect(calls[1]).toMatchObject({ method: "GET", query: { code: "STREAM10" } });
    await bv(["attribution", "codes", "list", "creator", "--json"], f);
    expect(calls[2]).toMatchObject({ method: "GET", query: { touchType: "creator" } });
    await bv(["attribution", "codes", "delete", "STREAM10", "--json"], f);
    expect(calls[3]).toMatchObject({ method: "DELETE", query: { code: "STREAM10" } });
    expect((await bv(["attribution", "codes", "set", "X"], f)).code).toBe(EXIT.USAGE);
  });

  it("imports a CSV with quoted fields in requests of at most 1000 codes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-codes-"));
    const file = join(dir, "codes.csv");
    const lines = ["code,touchType,touch_id,campaign"];
    for (let i = 0; i < 1001; i++)
      lines.push(`C${i},creator,cr_${i},${i === 0 ? '"spring, big"' : ""}`);
    writeFileSync(file, lines.join("\n"));
    const { f, calls } = fakeFetch({});
    const r = await bv(["attribution", "codes", "import", file, "--json"], f);
    expect(r.code).toBe(EXIT.OK);
    expect(calls).toHaveLength(2);
    const first = (calls[0]?.body as { codes: Record<string, string>[] })?.codes;
    expect(first).toHaveLength(1000);
    expect(first[0]).toEqual({
      code: "C0",
      touchType: "creator",
      touchId: "cr_0",
      campaign: "spring, big",
    });
    expect((calls[1]?.body as { codes: unknown[] })?.codes).toHaveLength(1);
  });

  it("refuses a CSV with no header or a row without an id", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-codes-"));
    const bad = join(dir, "bad.csv");
    const { f } = fakeFetch({});
    writeFileSync(bad, "code,touchType\nA,creator");
    expect((await bv(["attribution", "codes", "import", bad], f)).code).toBe(EXIT.USAGE);
    writeFileSync(bad, "code,touchType,touchId\nA,creator,");
    expect((await bv(["attribution", "codes", "import", bad], f)).code).toBe(EXIT.USAGE);
  });

  it("sends link, source, exposure and meta grouping on the attribution report", async () => {
    const { f, calls } = fakeFetch({ rows: [] });
    await bv(
      [
        "query",
        "attribution",
        "--group-by",
        "meta.server",
        "--source",
        "code",
        "--link",
        "abc123XYZ",
        "--include-exposure",
        "--json",
      ],
      f,
    );
    expect(calls[0]).toMatchObject({
      path: "/api/v1/analytics/attribution",
      query: { groupBy: "meta.server", source: "code", link: "abc123XYZ", includeExposure: "true" },
    });
    await bv(["query", "attribution", "--group-by", "link", "--json"], f);
    expect(calls[1]?.query).toMatchObject({ groupBy: "link" });
    expect(calls[1]?.query.includeExposure).toBeUndefined();
    expect((await bv(["query", "attribution", "--group-by", "meta.bad key"], f)).code).toBe(
      EXIT.USAGE,
    );
  });
});
