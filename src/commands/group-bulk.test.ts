import { describe, expect, it } from "vitest";
import { parseGroups } from "./group-bulk.ts";

describe("group import file (EV-94)", () => {
  it("reads NDJSON as written", () => {
    expect(parseGroups('{"groupId":"a","traits":{"x":1}}\n{"groupId":"b"}\n', "g.ndjson")).toEqual([
      { groupId: "a", traits: { x: 1 } },
      { groupId: "b" },
    ]);
  });

  it("reads a CSV: group fields, then traits; empty leaves alone, null removes", () => {
    const csv = 'groupId,kind,plan,seats,note\nstore:1,store,pro,5,"a, b"\nstore:2,,null,,\n';
    expect(parseGroups(csv, "g.csv")).toEqual([
      { groupId: "store:1", kind: "store", traits: { plan: "pro", seats: 5, note: "a, b" } },
      { groupId: "store:2", traits: { plan: null } },
    ]);
  });
});
