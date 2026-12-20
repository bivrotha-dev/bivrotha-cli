import { describe, expect, it } from "vitest";
import { parseArgs, str } from "./args.ts";

describe("aspects flags that take a value (PF-P29, PF-P31)", () => {
  it("reads the word after the flag as its value, not as a positional", () => {
    const a = parseArgs([
      "aspects",
      "list",
      "--min-profiles",
      "25",
      "--subject-kind",
      "group",
      "--fed-by",
      "interests",
    ]);
    expect(str(a, "--min-profiles")).toBe("25");
    expect(str(a, "--subject-kind")).toBe("group");
    expect(str(a, "--fed-by")).toBe("interests");
    expect(a.pos).toEqual(["aspects", "list"]);
  });

  it("takes --cardinality and --values the same way", () => {
    const a = parseArgs(["aspects", "put", "x.y", "--cardinality", "many", "--values", "a,b"]);
    expect(str(a, "--cardinality")).toBe("many");
    expect(str(a, "--values")).toBe("a,b");
    expect(a.pos).toEqual(["aspects", "put", "x.y"]);
  });

  it("keeps the switches of the command bare", () => {
    const a = parseArgs(["aspects", "list", "--held", "--affected", "group"]);
    expect(a.flags.get("--held")).toBe(true);
    expect(a.flags.get("--affected")).toBe(true);
    expect(a.pos).toEqual(["aspects", "list", "group"]);
  });
});
