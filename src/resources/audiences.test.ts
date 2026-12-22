import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Client } from "../http.ts";
import { RESOURCES, runResource } from "../resources.ts";

const defined = <T>(v: T | null | undefined): T => v as T;

const call = async (argv: string[]) => {
  const calls: unknown[][] = [];
  const c = { ctx: { org: "o1" }, mgmt: async (...a: unknown[]) => calls.push(a) };
  const r = defined(RESOURCES.find((x) => x.name === "audiences"));
  await runResource(c as unknown as Client, r, parseArgs(argv));
  return calls[0];
};

describe("audiences (AJ-21, AJ-31)", () => {
  it("create --template saves the audience a template builds", async () => {
    expect(
      await call([
        "audience",
        "create",
        "--template",
        "slipping_away",
        "--name",
        "Quiet",
        "--param",
        "keyEvent=login",
        "--param",
        "quietDays=21",
      ]),
    ).toEqual([
      "POST",
      "audiences/templates/slipping_away",
      {
        body: {
          orgId: "o1",
          params: { keyEvent: "login", quietDays: 21 },
          name: "Quiet",
          save: true,
        },
      },
    ]);
  });
  it("create --template needs a name", async () => {
    await expect(call(["audience", "create", "--template", "activated"])).rejects.toThrow(
      /usage: bivrotha audiences create --template/,
    );
  });
  it("create without --template is the plain create", async () => {
    expect(await call(["audiences", "create", "--data", '{"name":"A"}'])).toEqual([
      "POST",
      "audiences",
      { query: {}, body: { name: "A" } },
    ]);
  });
  it("rename PATCHes the name alone", async () => {
    expect(await call(["audiences", "rename", "a1", "New name", "--dry-run"])).toEqual([
      "PATCH",
      "audiences/a1",
      { query: { dryRun: "1" }, body: { name: "New name" } },
    ]);
  });
  it("rename needs a name", async () => {
    await expect(call(["audiences", "rename", "a1"])).rejects.toThrow(
      /usage: bivrotha audiences rename/,
    );
  });
  it("templates --vertical filters", async () => {
    expect(await call(["audiences", "templates", "--vertical", "ecommerce"])).toEqual([
      "GET",
      "audiences/templates",
      { query: { vertical: "ecommerce" } },
    ]);
  });
});
