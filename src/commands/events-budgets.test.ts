import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { releaseBody, usageRows } from "./events.ts";

describe("events policy usage and quarantine release (EV-68)", () => {
  it("lists the budgets fullest first with their percent", () => {
    const rows = usageRows({
      usage: {
        page_view: { used: 40, budget: 100, held: 0, resetsAt: "2026-12-20T00:00:00.000Z" },
        search: { used: 10, budget: 10, held: 20, resetsAt: "2026-12-20T00:00:00.000Z" },
      },
    });
    expect(rows.map((r) => [r.event, r.percent])).toEqual([
      ["search", 100],
      ["page_view", 40],
    ]);
    expect(rows[0]).toMatchObject({ used: 10, budget: 10, held: 20 });
    expect(usageRows({})).toEqual([]);
    expect(usageRows(null)).toEqual([]);
  });
  it("builds the release body from the flags and refuses a bad limit", () => {
    expect(releaseBody(parseArgs(["events", "quarantine", "release"]))).toEqual({
      reason: "policy:over_budget",
    });
    expect(
      releaseBody(
        parseArgs([
          "events",
          "quarantine",
          "release",
          "--name",
          "search",
          "--from",
          "2026-12-19T00:00:00Z",
          "--limit",
          "500",
          "--dry-run",
        ]),
      ),
    ).toEqual({
      reason: "policy:over_budget",
      eventName: "search",
      from: "2026-12-19T00:00:00Z",
      limit: 500,
      dryRun: true,
    });
    expect(() => releaseBody(parseArgs(["events", "quarantine", "release", "--limit", "0"]))).toThrow(
      /limit/,
    );
  });
});
