import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { countsQuery, countsRow } from "./events.ts";

describe("events counts (OP-66)", () => {
  it("maps the flags to the GET /v1/events/counts query", () => {
    const a = parseArgs([
      "events",
      "counts",
      "--from",
      "2026-12-19T10:00:00Z",
      "--to",
      "2026-12-19T11:00:00Z",
      "--bucket",
      "day",
    ]);
    expect(countsQuery(a)).toEqual({
      from: "2026-12-19T10:00:00Z",
      to: "2026-12-19T11:00:00Z",
      bucket: "day",
    });
    const ids = parseArgs(["events", "counts", "--from-id", "a", "--to-id", "b"]);
    expect(countsQuery(ids)).toEqual({ fromId: "a", toId: "b" });
    expect(countsQuery(parseArgs(["events", "counts"]))).toEqual({});
  });

  it("shows only the statuses that have events in a table row", () => {
    expect(
      countsRow({
        start: "2026-12-19T10:00:00Z",
        total: 6,
        byStatus: { queued: 1, stored: 5, failed: 0 },
      }),
    ).toEqual({ start: "2026-12-19T10:00:00Z", total: 6, queued: 1, stored: 5 });
  });
});
