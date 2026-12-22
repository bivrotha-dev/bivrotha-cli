import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Client } from "../http.ts";
import { RESOURCES, runResource } from "../resources.ts";

const defined = <T>(v: T | null | undefined): T => v as T;

const call = async (argv: string[]) => {
  const calls: unknown[][] = [];
  const c = { ctx: { org: "o1" }, mgmt: async (...a: unknown[]) => calls.push(a) };
  const r = defined(RESOURCES.find((x) => x.name === "milestones"));
  await runResource(c as unknown as Client, r, parseArgs(argv));
  return calls[0];
};

describe("milestones (MK-18)", () => {
  it("delete <key> sends DELETE /milestones?key=", async () => {
    expect(await call(["milestones", "delete", "first_sale"])).toEqual([
      "DELETE",
      "milestones",
      { query: { key: "first_sale" } },
    ]);
  });
  it("delete without a key is a usage error", async () => {
    await expect(call(["milestones", "delete"])).rejects.toThrow(
      /usage: bivrotha milestones delete/,
    );
  });
  it("get with no key reads the list, update replaces it", async () => {
    expect((await call(["milestones", "get"]))?.slice(0, 2)).toEqual(["GET", "milestones"]);
    expect(
      (await call(["milestones", "update", "--data", '{"milestones":[]}']))?.slice(0, 2),
    ).toEqual(["PUT", "milestones"]);
  });
});
