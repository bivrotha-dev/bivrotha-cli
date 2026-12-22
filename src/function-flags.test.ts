import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import { functionBody } from "./function-flags.ts";
import type { Client } from "./http.ts";
import { RESOURCES, runResource } from "./resources.ts";

const file = join(mkdtempSync(join(tmpdir(), "bv-fn-")), "function.js");
writeFileSync(file, "function request(e){ return null }\n");

const run = async (argv: string[]) => {
  const calls: unknown[][] = [];
  const c = {
    ctx: { org: "o1" },
    mgmt: async (...a: unknown[]) => {
      calls.push(a);
      return {};
    },
  };
  const r = RESOURCES.find((x) => x.name === argv[0]);
  if (!r) throw new Error(`no resource ${argv[0]}`);
  await runResource(c as unknown as Client, r, parseArgs(argv));
  return calls;
};

describe("-f and --allowed-host (IN-96)", () => {
  it("builds function: {source, allowedHosts}, repeated hosts lower-cased", () => {
    const b = functionBody(
      parseArgs([
        "-f",
        file,
        "--allowed-host",
        "Api.Vendor.example",
        "--allowed-host",
        "b.example.com",
      ]),
    );
    expect(b).toEqual({
      function: {
        source: "function request(e){ return null }\n",
        allowedHosts: ["api.vendor.example", "b.example.com"],
      },
    });
  });
  it("is empty without either flag", () => {
    expect(functionBody(parseArgs(["destinations", "create"]))).toEqual({});
  });
  it("needs a host with -f, a file with a host, and exact hostnames", () => {
    expect(() => functionBody(parseArgs(["-f", file]))).toThrow(/allowed-host/);
    expect(() => functionBody(parseArgs(["--allowed-host", "a.example"]))).toThrow(/-f/);
    for (const bad of [
      "https://a.example",
      "a.example:443",
      "*.example.com",
      "10.0.0.1",
      "a.example/x",
    ])
      expect(() => functionBody(parseArgs(["-f", file, "--allowed-host", bad]))).toThrow(
        /exact hostname/,
      );
    const six = ["a", "b", "c", "d", "e", "f"].flatMap((h) => [
      "--allowed-host",
      `${h}.example.com`,
    ]);
    expect(() => functionBody(parseArgs(["-f", file, ...six]))).toThrow(/at most 5/);
  });
  it("destinations create makes a custom.function destination", async () => {
    const [call] = await run([
      "destinations",
      "create",
      "--name",
      "orders",
      "-f",
      file,
      "--allowed-host",
      "api.vendor.example",
    ]);
    expect(call?.[0]).toBe("POST");
    expect(call?.[1]).toBe("destinations");
    expect((call?.[2] as { body: Record<string, unknown> })?.body).toMatchObject({
      orgId: "o1",
      name: "orders",
      catalogId: "custom.function",
      function: { allowedHosts: ["api.vendor.example"] },
    });
  });
  it("destinations preview posts the code and the sample event, nothing else", async () => {
    const [call] = await run([
      "destinations",
      "preview",
      "-f",
      file,
      "--allowed-host",
      "api.vendor.example",
      "--data",
      '{"event":{"name":"order_completed"}}',
    ]);
    expect(call?.[1]).toBe("destinations/functions/preview");
    expect((call?.[2] as { body: Record<string, unknown> })?.body).toMatchObject({
      event: { name: "order_completed" },
      function: { allowedHosts: ["api.vendor.example"] },
    });
  });
});
