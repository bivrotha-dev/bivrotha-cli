import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { explainQuery } from "./lookup.ts";

const q = (...argv: string[]) => explainQuery(parseArgs(argv));

describe("profile get --explain display (MK-98)", () => {
  it("reads display and the locale", () => {
    expect(q("profile", "get", "u7", "--explain", "display", "--locale", "es")).toEqual({
      explain: "display",
      locale: "es",
    });
    expect(parseArgs(["profile", "get", "u7", "--explain", "display"]).pos).toEqual([
      "profile",
      "get",
      "u7",
    ]);
  });

  it("keeps --explain as the evidence switch", () => {
    expect(q("profile", "get", "u7", "--explain")).toEqual({ explain: 1 });
    expect(q("profile", "get", "u7")).toEqual({});
  });

  it("refuses a locale without display and a bad tag", () => {
    expect(() => q("profile", "get", "u7", "--locale", "es")).toThrow(/--explain display/);
    expect(() => q("profile", "get", "u7", "--explain", "display", "--locale", "e s")).toThrow(
      /BCP 47/,
    );
  });
});
