import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { atFlag, classFlag } from "./lookup.ts";

// PF-14: `bivrotha lookup <subject> --at <time>` reads through the management API.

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
const urls: string[] = [];
const f = (async (url: string) => {
  urls.push(url);
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ known: false }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
  BIVROTHA_ORG: "00000000-0000-0000-0000-000000000001",
};
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });
const last = () => new URL(urls.at(-1) ?? "http://x");

describe("lookup --at (PF-14)", () => {
  it("reads the management API with the time", async () => {
    expect(await bv(["lookup", "account:900", "--at=2026-12-01T10:00:00Z"])).toBe(EXIT.OK);
    expect(last().pathname).toMatch(/\/profiles$/);
    expect(last().pathname).not.toMatch(/\/v1\/profiles\//);
    expect(last().searchParams.get("subject")).toBe("account:900");
    expect(last().searchParams.get("at")).toBe("2026-12-01T10:00:00.000Z");
  });

  it("profile get takes --at too, and a relative time is that long ago", async () => {
    expect(await bv(["profile", "get", "u1", "--at=24h"])).toBe(EXIT.OK);
    const at = Date.parse(last().searchParams.get("at") ?? "");
    expect(Date.now() - at).toBeGreaterThan(23.9 * 3_600_000);
    expect(Date.now() - at).toBeLessThan(24.1 * 3_600_000);
  });

  it("without --at it reads the edge's current document", async () => {
    expect(await bv(["lookup", "u1"])).toBe(EXIT.OK);
    expect(last().pathname).toMatch(/\/v1\/profiles\/u1$/);
    expect(last().searchParams.has("at")).toBe(false);
  });

  it("refuses a time it cannot read, and a lookup without a subject", async () => {
    const before = urls.length;
    expect(await bv(["lookup", "u1", "--at=yesterday-ish"])).toBe(EXIT.USAGE);
    expect(await bv(["lookup"])).toBe(EXIT.USAGE);
    expect(urls.length).toBe(before);
    expect(() => atFlag(parseArgs(["lookup", "u1", "--at"]))).toThrow(/needs a value/);
  });
});

describe("profile get --class (PF-Q12)", () => {
  it("reads the management API with the classes", async () => {
    expect(await bv(["profile", "get", "u1", "--class", "A,B"])).toBe(EXIT.OK);
    expect(last().pathname).toMatch(/\/profiles$/);
    expect(last().searchParams.get("class")).toBe("A,B");
    expect(last().searchParams.get("subject")).toBe("u1");
    expect(last().searchParams.has("at")).toBe(false);
  });

  it("takes a past time with it", async () => {
    expect(await bv(["lookup", "u1", "--at=2026-12-01T10:00:00Z", "--class=C"])).toBe(EXIT.OK);
    expect(last().searchParams.get("at")).toBe("2026-12-01T10:00:00.000Z");
    expect(last().searchParams.get("class")).toBe("C");
  });

  it("refuses a class that is not A, B or C before any call", async () => {
    const before = urls.length;
    expect(await bv(["profile", "get", "u1", "--class", "A,D"])).toBe(EXIT.USAGE);
    expect(urls.length).toBe(before);
    // a bare --class is refused by the parser, which knows it takes a value
    expect(() => classFlag(parseArgs(["profile", "get", "u1", "--class"]))).toThrow(
      /needs a value/,
    );
  });
});
