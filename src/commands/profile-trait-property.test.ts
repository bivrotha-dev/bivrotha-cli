import { describe, expect, it } from "vitest";
import { CliError, parseArgs } from "../args.ts";
import { sectionOptions } from "./lookup.ts";

const id = "0192b0f2-0000-7000-8000-0000000000aa";

describe("profile get --trait-property (EV-76)", () => {
  it("becomes the traitProperty query parameter", () => {
    expect(sectionOptions(parseArgs(["profile", "get", "u1", "--trait-property", id]))).toEqual({
      traitProperty: id,
    });
  });
  it("must be a property id, and needs a value", () => {
    expect(() =>
      sectionOptions(parseArgs(["profile", "get", "u1", "--trait-property", "self"])),
    ).toThrow(CliError);
    expect(() => sectionOptions(parseArgs(["profile", "get", "u1", "--trait-property"]))).toThrow(
      CliError,
    );
  });
});
