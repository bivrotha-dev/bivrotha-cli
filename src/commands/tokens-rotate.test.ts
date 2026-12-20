import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
import { allowedIpsFlag } from "../resources/_allowed-ips.ts";
import { overlapFlag, ROTATE_HELP } from "./tokens-rotate.ts";

const args = (...argv: string[]) => parseArgs(argv);

describe("tokens rotate (OP-31)", () => {
  it("reads --overlap-hours as 0 to 168 and leaves it out when absent", () => {
    expect(overlapFlag(args("tokens", "rotate"), ROTATE_HELP)).toBeUndefined();
    expect(overlapFlag(args("tokens", "rotate", "--overlap-hours", "0"), ROTATE_HELP)).toBe("0");
    expect(overlapFlag(args("tokens", "rotate", "--overlap-hours", "1.5"), ROTATE_HELP)).toBe(
      "1.5",
    );
    for (const bad of ["169", "-1", "soon"])
      expect(() =>
        overlapFlag(args("tokens", "rotate", "--overlap-hours", bad), ROTATE_HELP),
      ).toThrow(expect.objectContaining({ code: EXIT.USAGE }));
  });
});

describe("--allowed-ips (OP-100)", () => {
  it("sends the list, comma separated or repeated, and an empty list for an empty value", () => {
    expect(allowedIpsFlag(args("tokens", "create"))).toEqual({});
    expect(
      allowedIpsFlag(args("tokens", "create", "--allowed-ips", "203.0.113.0/24,198.51.100.7")),
    ).toEqual({
      allowedIps: ["203.0.113.0/24", "198.51.100.7"],
    });
    expect(
      allowedIpsFlag(
        args("tokens", "create", "--allowed-ips", "10.0.0.1", "--allowed-ips", "10.0.0.2"),
      ),
    ).toEqual({ allowedIps: ["10.0.0.1", "10.0.0.2"] });
    expect(allowedIpsFlag(args("tokens", "update", "x", "--allowed-ips", ""))).toEqual({
      allowedIps: [],
    });
  });
});
