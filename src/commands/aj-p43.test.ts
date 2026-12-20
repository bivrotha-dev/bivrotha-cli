import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

// AJ-109: `bivrotha query explain` posts to the explain route.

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
const calls: { url: string; init: RequestInit }[] = [];
const f = (async (url: string, init: RequestInit) => {
  calls.push({ url, init });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ change: -4, contributors: [] }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_ORG: "00000000-0000-0000-0000-000000000001",
};
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });
const last = () => calls.at(-1) as { url: string; init: RequestInit };

describe("query explain (AJ-109)", () => {
  it("posts the report, the periods and the dimensions", async () => {
    expect(
      await bv([
        "query",
        "explain",
        "--report",
        "3f2b8c1e-5d4a-4b7e-9c61-0a1b2c3d4e5f",
        "--from",
        "2026-12-10",
        "--to",
        "2026-12-17",
        "--dimensions",
        "country,utm_campaign",
        "--top",
        "3",
      ]),
    ).toBe(EXIT.OK);
    expect(new URL(last().url).pathname).toBe("/api/v1/analytics/explain");
    expect(last().init.method).toBe("POST");
    const body = JSON.parse(String(last().init.body));
    expect(body.report).toBe("3f2b8c1e-5d4a-4b7e-9c61-0a1b2c3d4e5f");
    expect(body.from).toBe("2026-12-10T00:00:00.000Z");
    expect(body.dimensions).toEqual(["country", "utm_campaign"]);
    expect(body.top).toBe(3);
  });

  it("takes a definition instead of a report", async () => {
    const definition = { kind: "series", params: { event: "signup_completed" } };
    expect(await bv(["query", "explain", "--definition", JSON.stringify(definition)])).toBe(
      EXIT.OK,
    );
    expect(JSON.parse(String(last().init.body)).report).toEqual({ definition });
  });

  it("needs exactly one of a report and a definition", async () => {
    const before = calls.length;
    expect(await bv(["query", "explain"])).toBe(EXIT.USAGE);
    expect(calls.length).toBe(before);
  });
});
