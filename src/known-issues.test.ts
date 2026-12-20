import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import { runDoctor } from "./commands/doctor.ts";
import { resolveCtx } from "./ctx.ts";
import { detectSdks, relevantIssues } from "./known-issues.ts";
import { VERSION } from "./meta.ts";

const L4 = {
  id: "L4",
  title: "The Prebid ID module has no writer for `bv_nid`",
  area: "sdk",
  affects: { package: "@bivrotha/prebid-id" },
  workaround: "Use the Prebid RTD module.",
  docs: "https://bivrotha.com/docs/sdks",
};
const L3 = {
  id: "L3",
  title: "Slot-scoped catalogs are not applied",
  area: "edge",
  affects: { route: "POST /v1/recommend" },
  workaround: "Send candidateIds.",
  docs: "https://bivrotha.com/docs/recommendations",
};

/** A fetch that answers the known-issues route from `byQuery` (null: 404) and the rest with 404. */
function fake(byQuery: (q: URLSearchParams) => unknown[] | Error | null) {
  const urls: string[] = [];
  const f = async (url: string) => {
    urls.push(url);
    const [path, qs] = url.replace(/^https?:\/\/[^/]+/, "").split("?");
    const hit = path === "/api/v1/known-issues" ? byQuery(new URLSearchParams(qs ?? "")) : null;
    if (hit instanceof Error) throw hit;
    const text = JSON.stringify(hit ? { updatedAt: "2026-12-19", issues: hit } : { error: "x" });
    return {
      ok: !!hit,
      status: hit ? 200 : 404,
      headers: { get: () => "application/json" },
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, urls };
}

const ctx = () => ({
  ...resolveCtx(parseArgs([]), {}, { profiles: {} }),
  token: "t",
  org: "o1",
  property: "p1",
  apiKey: "bvk_bad",
});

const lastIssues = (cs: { check: string; detail?: string }[]) =>
  cs.findLast((c) => c.check === "known-issues");

describe("known issues in doctor (DX-102)", () => {
  it("asks for each package at its version and each failed area, once per issue", async () => {
    const { f, urls } = fake((q) => {
      if (q.get("package") === "@bivrotha/prebid-id") return [L4];
      return q.get("area") === "edge" ? [L3, L4] : [];
    });
    const issues = await relevantIssues(
      "https://app.test",
      f,
      { "@bivrotha/cli": "0.4.0", "@bivrotha/prebid-id": "" },
      ["edge", "edge"],
    );
    expect(issues.map((i) => i.id).sort()).toEqual(["L3", "L4"]);
    expect(urls.sort()).toEqual([
      "https://app.test/api/v1/known-issues?status=open&area=edge",
      "https://app.test/api/v1/known-issues?status=open&package=%40bivrotha%2Fcli&version=0.4.0",
      "https://app.test/api/v1/known-issues?status=open&package=%40bivrotha%2Fprebid-id",
    ]);
  });

  it("doctor ends with a warn per issue of a failed area, with the workaround", async () => {
    const { f } = fake((q) => (q.get("area") === "management" ? [L3] : []));
    const checks = await runDoctor({ ...ctx(), token: undefined }, f, { roundTripMs: 10 });
    const last = checks.filter((c) => c.check === "known-issues");
    // the readiness checklist (OP-32) follows it as the last section
    expect(checks.at(-2)?.check).toBe("known-issues");
    expect(last).toEqual([
      {
        check: "known-issues",
        status: "warn",
        detail:
          "L3 Slot-scoped catalogs are not applied. Send candidateIds. https://bivrotha.com/docs/recommendations",
      },
    ]);
  });

  it("doctor reports pass when nothing applies and skip when the list is unreachable", async () => {
    const none = await runDoctor(ctx(), fake(() => []).f, { roundTripMs: 10 });
    expect(lastIssues(none)).toMatchObject({ check: "known-issues", status: "pass" });
    const offline = await runDoctor(ctx(), fake(() => new Error("ENOTFOUND")).f, {
      roundTripMs: 10,
    });
    expect(lastIssues(offline)).toMatchObject({ check: "known-issues", status: "skip" });
    expect(lastIssues(offline)?.detail).toContain("ENOTFOUND");
    // a server without the route (404) is a skip too, never a failure
    const old = await runDoctor(ctx(), fake(() => null).f, { roundTripMs: 10 });
    expect(lastIssues(old)).toMatchObject({ check: "known-issues", status: "skip" });
  });

  it("detects the @bivrotha packages of a project, installed version first", () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-sdks-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        dependencies: { "@bivrotha/node": "^0.3.0", "@bivrotha/sdk": "latest", left: "1.0.0" },
        devDependencies: { "@bivrotha/react": "~0.2.1" },
      }),
    );
    mkdirSync(join(dir, "node_modules", "@bivrotha", "node"), { recursive: true });
    writeFileSync(
      join(dir, "node_modules", "@bivrotha", "node", "package.json"),
      JSON.stringify({ version: "0.3.4" }),
    );
    expect(detectSdks(dir)).toEqual({
      "@bivrotha/cli": VERSION,
      "@bivrotha/node": "0.3.4",
      "@bivrotha/sdk": "",
      "@bivrotha/react": "0.2.1",
    });
    expect(detectSdks(join(dir, "nope"))).toEqual({ "@bivrotha/cli": VERSION });
  });
});
