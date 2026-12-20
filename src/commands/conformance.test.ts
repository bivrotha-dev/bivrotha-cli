import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { INVARIANTS, verify, windowMs } from "./conformance.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};
const GOOD = {
  id: "0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b",
  status: "stored",
  sdk: "my-client",
  purposes: { claimed: ["PURPOSE_ANALYTICS"] },
};

function cli(pages: unknown[], env: Record<string, string> = {}) {
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const f = async (url: string, init?: { headers?: Record<string, string> }) => {
    urls.push(url);
    headers.push(init?.headers ?? {});
    const text = JSON.stringify(pages.shift() ?? { events: [] });
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => text };
  };
  const out: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: () => undefined };
  const bv = (argv: string[]) =>
    run(argv, io, {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_API_KEY: "bvk_x",
        ...env,
      },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, urls, headers, out };
}

describe("conformance invariants", () => {
  it("are the ones of sdk/conformance.json mobile.invariants", () => {
    const file = JSON.parse(
      readFileSync(new URL("../../testdata/conformance.json", import.meta.url), "utf8"),
    );
    expect(INVARIANTS).toEqual(file.mobile.invariants);
  });

  it("windowMs reads s, m, h and d", () => {
    expect(windowMs("90s")).toBe(90_000);
    expect(windowMs("10m")).toBe(600_000);
    expect(windowMs("2h")).toBe(7_200_000);
    expect(windowMs("1d")).toBe(86_400_000);
    expect(() => windowMs("10")).toThrow();
    expect(() => windowMs("0m")).toThrow();
  });

  it("verify names the failing invariant and the events", () => {
    const r = verify([
      GOOD,
      { ...GOOD, id: "not-a-uuid", sdk: "", schemaVersion: 3 },
      { ...GOOD, status: "anonymous", purposes: { claimed: ["PURPOSE_ADVERTISING"] } },
    ]);
    const failing = r.filter((x) => !x.ok).map((x) => x.name);
    expect(failing).toEqual(["eventId", "purpose", "sdk", "schemaVersion", "consentFirst"]);
    expect(r.find((x) => x.name === "eventId")?.events).toEqual(["not-a-uuid"]);
    const short = verify([GOOD, { ...GOOD, purposes: { claimed: ["analytics"] } }]);
    expect(short.every((x) => x.ok)).toBe(true);
  });
});

describe("conformance verify", () => {
  it("reads the window with the edge key and passes a clean client", async () => {
    const c = cli([{ events: [GOOD], nextCursor: "c1" }, { events: [GOOD] }]);
    expect(await c.bv(["conformance", "verify", "--property", "p1", "--since", "5m"])).toBe(
      EXIT.OK,
    );
    expect(c.urls).toHaveLength(2);
    expect(c.urls[0]).toContain("https://edge.bivrotha.com/v1/events?from=");
    expect(c.urls[1]).toContain("cursor=c1");
    expect(c.headers[0]).toMatchObject({
      "x-bivrotha-property": "p1",
      "x-bivrotha-secret": "bvk_x",
    });
    expect(c.out.join("")).toContain("pass  eventId");
  });

  it("exits 1 and prints FAIL when an invariant fails", async () => {
    const c = cli([{ events: [{ ...GOOD, sdk: "" }] }]);
    expect(await c.bv(["conformance", "verify", "--property", "p1"])).toBe(EXIT.ERROR);
    expect(c.out.join("")).toContain("FAIL  sdk");
  });

  it("needs a key and a property, and a verify word", async () => {
    expect(await cli([], { BIVROTHA_API_KEY: "" }).bv(["conformance", "verify"])).toBe(EXIT.USAGE);
    expect(await cli([]).bv(["conformance"])).toBe(EXIT.USAGE);
  });
});
