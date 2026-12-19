import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Client } from "../http.ts";
import { RESOURCES, runResource } from "../resources.ts";

const go = async (name: string, argv: string[]) => {
  const calls: unknown[][] = [];
  const c = { ctx: {}, mgmt: async (...a: unknown[]) => calls.push(a) } as unknown as Client;
  const r = RESOURCES.find((x) => x.name === name);
  if (!r) throw new Error(name);
  await runResource(c, r, parseArgs([name, ...argv]));
  return calls[0];
};

describe("properties update --guest-retention-days (PF-21)", () => {
  it("sends the days as a number", async () => {
    expect(await go("properties", ["update", "p1", "--guest-retention-days", "90"])).toEqual([
      "PUT",
      "properties/p1",
      { body: { guestRetentionDays: 90 } },
    ]);
  });
  it("default clears it back to the org default", async () => {
    const c = await go("properties", ["update", "p1", "--guest-retention-days", "default"]);
    expect(c?.[2]).toEqual({ body: { guestRetentionDays: null } });
  });
  it("combines with --data and --test-mode", async () => {
    const c = await go("properties", [
      "update",
      "p1",
      "--data",
      '{"nicheNode":"news"}',
      "--test-mode",
      "off",
      "--guest-retention-days",
      "395",
    ]);
    expect(c?.[2]).toEqual({
      body: { nicheNode: "news", testMode: false, guestRetentionDays: 395 },
    });
  });
  it.each(["0", "396", "x", "1.5", "-3"])("refuses %s", async (v) => {
    await expect(go("properties", ["update", "p1", "--guest-retention-days", v])).rejects.toThrow(
      /guest-retention-days/,
    );
  });
  it("refuses the flag without a value", async () => {
    await expect(go("properties", ["update", "p1", "--guest-retention-days"])).rejects.toThrow(
      /needs a value|guest-retention-days/,
    );
  });
});

describe("rules update --shared-device-weight (PF-22)", () => {
  it("sends the weight with the rules", async () => {
    const c = await go("rules", [
      "update",
      "--data",
      '{"priority":["account_id"]}',
      "--shared-device-weight",
      "0.3",
    ]);
    expect(c).toEqual([
      "PUT",
      "identity/rules",
      { body: { priority: ["account_id"], sharedDeviceWeight: 0.3 } },
    ]);
  });
  it("create is the same call; no flag leaves the weight out so the active value stays", async () => {
    const c = await go("rules", ["create", "--data", '{"priority":[]}']);
    expect(c?.[2]).toEqual({ body: { priority: [] } });
  });
  it("accepts 0 and 1, refuses anything outside 0..1", async () => {
    expect((await go("rules", ["update", "--shared-device-weight", "0"]))?.[2]).toEqual({
      body: { sharedDeviceWeight: 0 },
    });
    expect((await go("rules", ["update", "--shared-device-weight", "1"]))?.[2]).toEqual({
      body: { sharedDeviceWeight: 1 },
    });
    for (const v of ["1.1", "-0.1", "abc", ""])
      await expect(go("rules", ["update", "--shared-device-weight", v])).rejects.toThrow(
        /shared-device-weight/,
      );
  });
});
