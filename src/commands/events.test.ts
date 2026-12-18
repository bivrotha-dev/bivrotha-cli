import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { deleteQuery } from "./events.ts";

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
