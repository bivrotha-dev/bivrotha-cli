import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Fetch } from "../http.ts";
import { api, splitPath } from "./api.ts";
import type { Env } from "./env.ts";

describe("splitPath", () => {
  it("separates the query", () => {
    expect(splitPath("/keys?propertyId=p1&x=a%20b")).toEqual({
      path: "/keys",
      query: { propertyId: "p1", x: "a b" },
    });
  });
  it("needs a leading slash", () => {
    expect(() => splitPath("keys")).toThrow(/must start with/);
  });
});

describe("api batch (DX-88)", () => {
  const run = async (argv: string[], file?: string) => {
    const seen: { url: string; body: unknown }[] = [];
    const dir = mkdtempSync(join(tmpdir(), "bv-batch-"));
    const path = join(dir, "batch.json");
    writeFileSync(path, file ?? JSON.stringify({ requests: [{ method: "GET", path: "/limits" }] }));
    const e = {
      args: parseArgs(argv.map((x) => (x === "FILE" ? path : x))),
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ ok: true, results: [] }), { status: 200 });
      }) as unknown as Fetch,
      ctx: () => ({
        apiUrl: "https://app",
        token: "t",
        dryRun: argv.includes("--dry-run"),
      }),
    } as unknown as Env;
    await api(e);
    return seen;
  };
  it("sends atomic and a body-level dryRun, never ?dryRun=1", async () => {
    const [call] = await run(["api", "batch", "-f", "FILE", "--atomic", "--dry-run"]);
    expect(call?.url).toBe("https://app/api/v1/batch");
    expect(call?.body).toEqual({
      requests: [{ method: "GET", path: "/limits" }],
      atomic: true,
      dryRun: true,
    });
  });
  it("sends only what is asked for", async () => {
    const [call] = await run(["api", "batch", "--file", "FILE"]);
    expect(call?.body).toEqual({ requests: [{ method: "GET", path: "/limits" }] });
  });
  it("needs a file with requests", async () => {
    await expect(run(["api", "batch"])).rejects.toThrow(/bivrotha api batch/);
    await expect(run(["api", "batch", "-f", "FILE"], "{}")).rejects.toThrow(/requests/);
  });
});
