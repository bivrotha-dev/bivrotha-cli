import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import type { Client } from "./http.ts";
import { RESOURCES, runResource } from "./resources.ts";

const defined = <T>(v: T | null | undefined): T => v as T;

const journeys = RESOURCES.find((r) => r.name === "journeys");

const run = async (...argv: string[]) => {
  const calls: unknown[] = [];
  const mgmt = async (...a: unknown[]) => calls.push(a);
  const c = { ctx: { org: "o1" }, mgmt } as unknown as Client;
  await runResource(c, defined(journeys), parseArgs(["journeys", ...argv]));
  return calls[0];
};

describe("journey templates (AJ-60)", () => {
  it("templates lists them", async () => {
    expect(await run("templates")).toEqual(["GET", "journeys/templates"]);
  });
  it("create --template builds the journey from a template, numbers as numbers", async () => {
    expect(
      await run(
        "create",
        "--name",
        "Cart",
        "--template",
        "abandoned_cart",
        "--destination",
        "d1",
        "--param",
        "waitSecs=60",
        "--param",
        "purpose=advertising",
      ),
    ).toEqual([
      "POST",
      "journeys",
      {
        query: {},
        body: {
          orgId: "o1",
          name: "Cart",
          template: {
            key: "abandoned_cart",
            destination: "d1",
            params: { waitSecs: 60, purpose: "advertising" },
          },
        },
      },
    ]);
  });
  it("create --template needs a destination", async () => {
    await expect(run("create", "--name", "Cart", "--template", "abandoned_cart")).rejects.toThrow(
      /--destination/,
    );
  });
  it("create without --template is the plain create", async () => {
    expect(await run("create", "--name", "Plain")).toEqual([
      "POST",
      "journeys",
      { query: {}, body: { orgId: "o1", name: "Plain" } },
    ]);
  });
});
