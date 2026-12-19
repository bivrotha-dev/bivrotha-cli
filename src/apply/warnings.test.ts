import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../cli.ts";
import { formatWarning } from "./warnings.ts";

const cfgPath = join(tmpdir(), `bv-warnings-${process.pid}.yaml`);
const yaml = `audiences:
  - name: vips
    purpose: analytics
    definition:
      version: 2
      root:
        op: leaf
        predicate: {type: event, name: purchse, where: [], op: gte, count: 1, window_days: 30}
`;

function server(warnings: unknown[]) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const path = (url.split("/api/v1/")[1] ?? "").split("?")[0] ?? "";
    calls.push(`${init?.method ?? "GET"} ${path}`);
    const body = path === "audiences/preview" ? { estimate: 0, warnings } : [];
    return { ok: true, status: 200, json: async () => body };
  });
  return calls;
}
const w = {
  code: "unknown_event",
  path: "definition.root.predicate.name",
  name: "purchse",
  suggestion: "purchase",
  message: "No event named purchse",
};
const args = ["plan", cfgPath, "--api", "http://x", "--org", "o1"];

afterEach(() => vi.unstubAllGlobals());

describe("plan warnings (AJ-14)", () => {
  it("prints each warning with its suggestion and still exits 0", async () => {
    server([w, { code: "always_true", path: "definition.root" }]);
    writeFileSync(cfgPath, yaml);
    const out: string[] = [];
    expect(await run(args, { out: (s) => out.push(s), err: () => {} })).toBe(0);
    expect(out.join("")).toContain(
      "warning audiences/vips root.predicate.name: unknown_event purchse (did you mean purchase?)",
    );
    expect(out.join("")).not.toContain("always_true");
  });
  it("--fail-on-warnings exits 5, and the JSON output carries the warnings", async () => {
    server([w]);
    writeFileSync(cfgPath, yaml);
    const err: string[] = [];
    expect(
      await run([...args, "--fail-on-warnings"], { out: () => {}, err: (s) => err.push(s) }),
    ).toBe(5);
    expect(err.join("")).toContain("--fail-on-warnings");
    const out: string[] = [];
    await run([...args, "--json"], { out: (s) => out.push(s), err: () => {} });
    expect(JSON.parse(out.join("")).warnings[0]).toMatchObject({
      code: "unknown_event",
      suggestion: "purchase",
    });
  });
  it("no warnings, no failure; formatWarning without a suggestion", async () => {
    server([]);
    writeFileSync(cfgPath, yaml);
    expect(await run([...args, "--fail-on-warnings"], { out: () => {}, err: () => {} })).toBe(0);
    expect(formatWarning({ resource: "audiences/a", path: "p", code: "c", name: "n" })).toBe(
      "warning audiences/a p: c n",
    );
  });
});
