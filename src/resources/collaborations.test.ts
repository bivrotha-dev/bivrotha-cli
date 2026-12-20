import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { resolveCtx } from "../ctx.ts";
import { client } from "../http.ts";
import { RESOURCES } from "../resources.ts";

const call = async (flag: string) => {
  const urls: string[] = [];
  const f = (async (u: string) => {
    urls.push(u);
    return new Response("{}", { headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const a = parseArgs(["collaborations", "run", "c1", flag]);
  const c = client(resolveCtx(a, { BIVROTHA_TOKEN: "t" }, { profiles: {} }), f);
  const res = RESOURCES.find((r) => r.name === "collaborations");
  await res?.custom?.run?.(c, a);
  return urls[0] ?? "";
};

describe("collaborations run", () => {
  it("--dry-run asks for the estimate and --sandbox for the sandbox", async () => {
    expect(await call("--dry-run")).toContain("dryRun=1");
    expect(await call("--dry-run")).not.toContain("sandbox");
    expect(await call("--sandbox")).toContain("sandbox=1");
  });
});
