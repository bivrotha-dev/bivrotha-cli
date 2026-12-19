import { describe, expect, it } from "vitest";
import { warnIfNet, warnOnce } from "./deprecation.ts";

describe("deprecation warnings (DX-53)", () => {
  it("net prints one line with the code and the removal version, once", () => {
    const out: string[] = [];
    warnIfNet("/usr/local/bin/net", (s) => out.push(s), {});
    warnIfNet("/usr/local/bin/net", (s) => out.push(s), {});
    expect(out).toEqual([
      "[bivrotha] BV-DEP-0008: net is deprecated since 0.2.0 and is removed in 0.6.0; use bivrotha (or bv). https://bivrotha.com/docs/deprecation-policy#bv-dep-0008\n",
    ]);
  });

  it("bivrotha and bv print nothing", () => {
    const out: string[] = [];
    const scripts = ["/x/bin/bivrotha", "/x/bin/bv", "C:\\x\\bivrotha.js", "/x/bin/network.js"];
    for (const s of [...scripts, undefined]) warnIfNet(s, (l) => out.push(l), {});
    expect(out).toEqual([]);
  });

  it("warnOnce writes a code once", () => {
    const out: string[] = [];
    warnOnce("BV-DEP-9000", "x", (s) => out.push(s), {});
    warnOnce("BV-DEP-9000", "x", (s) => out.push(s), {});
    expect(out).toEqual(["x\n"]);
  });

  it("BIVROTHA_SILENCE_DEPRECATIONS=1 silences it", () => {
    const out: string[] = [];
    warnIfNet("/usr/bin/net", (s) => out.push(s), { BIVROTHA_SILENCE_DEPRECATIONS: "1" });
    expect(out).toEqual([]);
  });
});
