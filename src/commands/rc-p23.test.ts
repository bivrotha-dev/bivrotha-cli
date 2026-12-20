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
const calls: { method: string; url: string }[] = [];
// two pages: the first names a cursor, the second ends
const f = (async (url: string, init?: { method?: string }) => {
  calls.push({ method: init?.method ?? "GET", url });
  const cursor = new URL(url).searchParams.get("cursor");
  const body = cursor
    ? { values: [{ value: "b" }], total: { shown: 3 }, nextCursor: null }
    : { values: [{ value: "a" }], total: { shown: 3 }, nextCursor: "c1" };
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify(body),
  };
}) as unknown as typeof fetch;
const out: string[] = [];
const io = { out: (s: string) => void out.push(s), err: () => undefined };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env: {
      BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
      CI: "1",
      BIVROTHA_API_KEY: "bvk_x",
      BIVROTHA_PROPERTY_ID: "p",
    },
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("recommend exposure (RC-55)", () => {
  it("reads GET /recommend/report/exposure with the slot, the field and the period", async () => {
    calls.length = 0;
    expect(
      await bv([
        "recommend",
        "exposure",
        "--slot",
        "home",
        "--field",
        "owner",
        "--from",
        "2026-12-01T00:00:00Z",
        "--to",
        "2026-12-08T00:00:00Z",
        "--limit",
        "20",
      ]),
    ).toBe(EXIT.OK);
    const u = new URL(String(calls.at(-1)?.url));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("GET");
    expect(u.pathname).toBe("/api/v1/recommend/report/exposure");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      slot: "home",
      field: "owner",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-08T00:00:00Z",
      limit: "20",
      org: "o1",
    });
  });

  it("--all follows nextCursor and lists every value once", async () => {
    calls.length = 0;
    out.length = 0;
    expect(await bv(["recommend", "exposure", "--slot", "home", "--all"])).toBe(EXIT.OK);
    expect(calls).toHaveLength(2);
    expect(new URL(String(calls[1]?.url)).searchParams.get("cursor")).toBe("c1");
    const printed = JSON.parse(out.join(""));
    expect(printed.values.map((v: { value: string }) => v.value)).toEqual(["a", "b"]);
    expect(printed.nextCursor).toBeNull();
  });

  it("a field other than owner or brand, or a bad limit, is a usage error that calls nothing", async () => {
    calls.length = 0;
    expect(await bv(["recommend", "exposure", "--field", "category"])).toBe(EXIT.USAGE);
    expect(await bv(["recommend", "exposure", "--limit", "0"])).toBe(EXIT.USAGE);
    expect(await bv(["recommend", "exposure", "--limit", "201"])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });
});
