import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import type { Client } from "../http.ts";
import { parseRekeyPairs, REKEY_CHUNK, rekeyFile } from "./identity-rekey.ts";

describe("parseRekeyPairs (EV-81)", () => {
  it("reads CSV and NDJSON, and writes both ids as account subjects", () => {
    expect(parseRekeyPairs("From,To\r\nu1,account:u2\r\n\r\n", "p.csv")).toEqual([
      { from: "account:u1", to: "account:u2" },
    ]);
    const nd = '{"from":"a","to":"b"}\n\n{"from":"c","to":"d"}\n';
    expect(parseRekeyPairs(nd, "p.ndjson")).toEqual([
      { from: "account:a", to: "account:b" },
      { from: "account:c", to: "account:d" },
    ]);
  });

  it("names the line of a bad pair", () => {
    const fail = (t: string, name = "p.ndjson") => {
      try {
        parseRekeyPairs(t, name);
      } catch (e) {
        return e as { message: string; code: number };
      }
      throw new Error("expected a usage error");
    };
    expect(fail('{"from":"a","to":"b"}\nnope').message).toBe("line 2: not JSON");
    expect(fail('{"from":"a","to":"a"}').message).toMatch(/^line 1: from and to are the same/);
    expect(fail('{"from":"a"}').message).toMatch(/^line 1: an account id is 1 to 256/);
    expect(fail("a,b\n", "p.csv").message).toMatch(/header must name from and to/);
    expect(fail("\n").code).toBe(EXIT.USAGE);
  });
});

describe("rekeyFile", () => {
  it("sends 1000 pairs to a request, with the flags, and lists what was refused", async () => {
    const sent: { pairs: unknown[]; merge?: boolean; dryRun?: boolean }[] = [];
    const c = {
      mgmt: async (_m: string, path: string, o: { body: (typeof sent)[number] }) => {
        expect(path).toBe("identity/rekey");
        sent.push(o.body);
        return {
          results: o.body.pairs.map((_, i) =>
            sent.length === 2 && i === 0
              ? { status: "target_exists", error: { code: "target_exists", message: "taken" } }
              : { status: "rekeyed" },
          ),
        };
      },
    } as unknown as Client;
    const text = Array.from({ length: REKEY_CHUNK + 5 }, (_, i) => `{"from":"a${i}","to":"b${i}"}`);
    const o = { merge: true, dryRun: false };
    const run = await rekeyFile(c, "p.ndjson", o, () => text.join("\n"));
    expect(sent.map((s) => s.pairs.length)).toEqual([REKEY_CHUNK, 5]);
    expect(sent[0]).toMatchObject({ merge: true });
    expect(sent[0]).not.toHaveProperty("dryRun");
    expect(run.counts).toEqual({ rekeyed: REKEY_CHUNK + 4, target_exists: 1 });
    expect(run.problems).toEqual([
      {
        pair: REKEY_CHUNK + 1,
        from: `account:a${REKEY_CHUNK}`,
        to: `account:b${REKEY_CHUNK}`,
        status: "target_exists",
        code: "target_exists",
        message: "taken",
      },
    ]);
  });
});
