import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { deleteQuery, revenueQuery } from "./events.ts";

describe("events delete query", () => {
  it("maps flags to the DELETE /events selector", () => {
    const a = parseArgs(["events", "delete", "--subject", "u1", "--name", "buy", "--dry-run"]);
    expect(deleteQuery(a, "p1")).toEqual({
      subject: "u1",
      eventName: "buy",
      propertyId: "p1",
      dryRun: "1",
    });
    expect(deleteQuery(parseArgs(["events", "delete"]))).toEqual({});
  });
});

describe("events revenue query", () => {
  it("needs a window and passes subject and property", () => {
    const a = parseArgs(["events", "revenue", "--from", "f", "--to", "t", "--subject", "e:1"]);
    expect(revenueQuery(a, "p1")).toEqual({
      from: "f",
      to: "t",
      subject: "e:1",
      propertyId: "p1",
    });
    expect(() => revenueQuery(parseArgs(["events", "revenue", "--from", "f"]))).toThrow();
  });
});
