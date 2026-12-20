import { describe, expect, it } from "vitest";
import { lintDefinition } from "./audiences-lint.ts";

const leaf = (predicate: Record<string, unknown>) => ({ op: "leaf", predicate });

describe("audiences lint (MK-103)", () => {
  it("warns on ne and not over a trait in a definition that is not absent unknown", () => {
    const ne = { version: 2, root: leaf({ type: "trait", path: "plan", op: "ne", value: "pro" }) };
    expect(lintDefinition(ne)).toHaveLength(1);
    const not = {
      version: 2,
      root: { op: "not", child: leaf({ type: "trait", path: "seal", op: "eq", value: true }) },
    };
    const w = lintDefinition(not);
    expect(w).toHaveLength(1);
    expect(w[0]?.path).toBe("root.child");
  });
  it("is quiet for absent unknown, an if_absent, or a presence test under not", () => {
    const ne = { version: 2, root: leaf({ type: "trait", path: "plan", op: "ne", value: "pro" }) };
    expect(lintDefinition({ ...ne, absent: "unknown" })).toEqual([]);
    const set = leaf({ type: "trait", path: "plan", op: "ne", value: "pro", if_absent: false });
    expect(lintDefinition({ version: 2, root: set })).toEqual([]);
    const exists = {
      version: 2,
      root: { op: "not", child: leaf({ type: "trait", path: "seal", op: "exists" }) },
    };
    expect(lintDefinition(exists)).toEqual([]);
  });
});
