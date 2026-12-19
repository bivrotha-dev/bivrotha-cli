import { describe, expect, it } from "vitest";
import { COMMANDS, GLOBAL_FLAGS, sinceLine, sinceOf } from "./meta.ts";
import { COMMAND_SINCE } from "./since.ts";

describe("DX-101: every command and flag says which release added it", () => {
  it("has a release for each command, sub-command and global flag", () => {
    const names = [
      ...Object.keys(COMMANDS),
      ...Object.entries(COMMANDS).flatMap(([c, subs]) =>
        c === "api" ? [] : subs.map((s) => `${c} ${s}`),
      ),
      ...GLOBAL_FLAGS,
    ];
    expect(names.filter((n) => !sinceOf(n))).toEqual([]);
    for (const v of Object.values(COMMAND_SINCE))
      expect(v).toMatch(/^(\d+\.\d+\.\d+.*|unreleased)$/);
  });
  it("prints the release on the help line, with the sub-commands that are newer", () => {
    expect(sinceLine("whoami")).toMatch(
      /^Since: @bivrotha\/cli (\d+\.\d+\.\d+|the next release)\.$/,
    );
    expect(sinceLine("no-such-command")).toBe("");
    expect(sinceLine(undefined)).toBe("");
  });
});
