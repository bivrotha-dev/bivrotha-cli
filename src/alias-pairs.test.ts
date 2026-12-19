import { describe, expect, it } from "vitest";
import { ALIAS_CHUNK, aliasFile, parsePairs } from "./alias-pairs.ts";
import { EXIT } from "./args.ts";
import type { Client } from "./http.ts";

describe("parsePairs", () => {
  it("reads NDJSON, skipping blank lines", () => {
    const t =
      '{"anonymousId":"s-1","accountId":"u-1","observedAt":"2025-03-01T10:00:00Z"}\n\n{"anonymousId":"s-2","accountId":"u-2"}\n';
    expect(parsePairs(t, "p.ndjson")).toEqual([
      { anonymousId: "s-1", accountId: "u-1", observedAt: "2025-03-01T10:00:00Z" },
      { anonymousId: "s-2", accountId: "u-2" },
    ]);
  });

  it("reads CSV with a header in any case or snake_case, and quoted cells", () => {
    const t = 'anonymous_id,AccountId,observedAt\r\n"s,1",u-1,2025-03-01T10:00:00Z\r\ns-2,u-2,\r\n';
    expect(parsePairs(t, "p.csv")).toEqual([
      { anonymousId: "s,1", accountId: "u-1", observedAt: "2025-03-01T10:00:00Z" },
      { anonymousId: "s-2", accountId: "u-2" },
    ]);
  });

  it("names the line of a bad pair and sends nothing", () => {
    const fail = (t: string, name = "p.ndjson") => {
      try {
        parsePairs(t, name);
      } catch (e) {
        return e as { message: string; code: number };
      }
      throw new Error("expected a usage error");
    };
    expect(fail('{"anonymousId":"a","accountId":"b"}\nnope').message).toBe("line 2: not JSON");
    expect(fail('{"anonymousId":"a"}').message).toMatch(/^line 1: anonymousId and accountId/);
    expect(fail('{"anonymousId":"a","accountId":"b","observedAt":"x"}').message).toMatch(
      /ISO 8601/,
    );
    expect(fail("a,b\n", "p.csv").message).toMatch(/header must name/);
    expect(fail("\n\n").code).toBe(EXIT.USAGE);
  });
});

describe("aliasFile", () => {
  it("chunks by 1000, numbers pairs over the file and lists the refused ones", async () => {
    const text = Array.from(
      { length: ALIAS_CHUNK + 5 },
      (_, i) => `{"anonymousId":"s-${i}","accountId":"u-${i}"}`,
    ).join("\n");
    const sent: { path: string; body: { pairs: unknown[]; dryRun?: boolean } }[] = [];
    const c = {
      edge: async (
        _m: string,
        path: string,
        o: { body: { pairs: unknown[]; dryRun?: boolean } },
      ) => {
        sent.push({ path, body: o.body });
        const n = o.body.pairs.length;
        return {
          results: Array.from({ length: n }, (_, index) =>
            sent.length === 2 && index === 2
              ? {
                  index,
                  status: "conflict",
                  error: { code: "identity_conflict", message: "shared" },
                }
              : { index, status: "linked" },
          ),
        };
      },
    } as unknown as Client;
    const r = await aliasFile(c, "p.ndjson", true, () => text);
    expect(sent.map((s) => s.body.pairs.length)).toEqual([ALIAS_CHUNK, 5]);
    expect(sent.every((s) => s.path === "v1/alias/batch" && s.body.dryRun === true)).toBe(true);
    expect(r.counts).toMatchObject({ linked: ALIAS_CHUNK + 4, conflict: 1 });
    expect(r.problems).toEqual([
      {
        pair: ALIAS_CHUNK + 3,
        anonymousId: `s-${ALIAS_CHUNK + 2}`,
        accountId: `u-${ALIAS_CHUNK + 2}`,
        status: "conflict",
        code: "identity_conflict",
        message: "shared",
      },
    ]);
  });

  it("a real run sends no dryRun flag", async () => {
    let body: unknown;
    const c = {
      edge: async (_m: string, _p: string, o: { body: unknown }) => {
        body = o.body;
        return { results: [{ index: 0, status: "merged" }] };
      },
    } as unknown as Client;
    const r = await aliasFile(c, "p.ndjson", false, () => '{"anonymousId":"a","accountId":"b"}');
    expect(body).toEqual({ pairs: [{ anonymousId: "a", accountId: "b" }] });
    expect(r).toMatchObject({ dryRun: false, pairs: 1, counts: { merged: 1 }, problems: [] });
  });
});
