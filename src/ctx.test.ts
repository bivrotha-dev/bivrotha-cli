import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import { resolveCtx } from "./ctx.ts";

const ctx = (env: Record<string, string>, argv: string[] = []) =>
  resolveCtx(parseArgs(argv), env, { profiles: {} });

describe("credential prefix (DX-11)", () => {
  it.each(["bvk_x", "bvp_x"])("refuses %s as the management token", (t) => {
    expect(() => ctx({ BIVROTHA_TOKEN: t })).toThrowError(/not_a_management_token/);
    expect(() => ctx({}, ["--token", t])).toThrowError(/not_a_management_token/);
  });

  it("never prints the token", () => {
    expect(() => ctx({ BIVROTHA_TOKEN: "bvk_topsecret" })).toThrowError(
      expect.objectContaining({ message: expect.not.stringContaining("topsecret") }),
    );
  });

  it("accepts a bvpat_ token and an OAuth access token", () => {
    expect(ctx({ BIVROTHA_TOKEN: "bvpat_x" }).token).toBe("bvpat_x");
    expect(ctx({ BIVROTHA_TOKEN: "eyJhbGciOi.x.y" }).token).toBe("eyJhbGciOi.x.y");
  });

  it("a bvk_ secret is still fine as the property key", () => {
    expect(ctx({ BIVROTHA_API_KEY: "bvk_x" }).apiKey).toBe("bvk_x");
  });
});
