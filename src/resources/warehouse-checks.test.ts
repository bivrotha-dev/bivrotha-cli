import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Client } from "../http.ts";
import { RESOURCES, runResource } from "../resources.ts";

const defined = <T>(v: T | null | undefined): T => v as T;

const call = async (argv: string[]) => {
  const calls: unknown[][] = [];
  const c = { ctx: { org: "o1" }, mgmt: async (...a: unknown[]) => calls.push(a) };
  const r = RESOURCES.find((x) => x.name === argv[0] || x.aliases?.includes(argv[0] ?? ""));
  await runResource(c as unknown as Client, defined(r), parseArgs(argv));
  return calls[0];
};

describe("warehouse connection test and model preview (IN-51)", () => {
  it("warehouse-connections test <id> posts to the connection's test route", async () => {
    expect((await call(["warehouse-connections", "test", "c1"]))?.slice(0, 2)).toEqual([
      "POST",
      "warehouse/connections/c1/test",
    ]);
  });

  it("create --test true --uses pull sends both as query parameters", async () => {
    const c = await call([
      "warehouse-connections",
      "create",
      "--data",
      '{"name":"w","driver":"postgres","secrets":{"dsn":"postgres://u:p@h/d"}}',
      "--test",
      "true",
      "--uses",
      "pull",
    ]);
    expect(c?.[1]).toBe("warehouse/connections");
    expect(c?.[2]).toMatchObject({ query: { test: "true", uses: "pull" } });
  });

  it("model-preview create posts the body to the preview route", async () => {
    const c = await call(["model-preview", "create", "--data", '{"modelId":"m1","limit":5}']);
    expect(c?.slice(0, 2)).toEqual(["POST", "warehouse/models/preview"]);
    expect(c?.[2]).toMatchObject({ body: { modelId: "m1", limit: 5 } });
  });

  it("model-preview has no list, get, update or delete", async () => {
    await expect(call(["model-preview", "list"])).rejects.toThrow(/not stored/);
  });
});
