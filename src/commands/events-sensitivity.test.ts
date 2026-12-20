import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { sensitivityBody } from "./events-sensitivity.ts";

const p = (...argv: string[]) => parseArgs(["events", "sensitivity-check", ...argv]);
const file = (v: unknown) => {
  const f = join(mkdtempSync(join(tmpdir(), "bv-")), "items.json");
  writeFileSync(f, JSON.stringify(v));
  return f;
};

describe("events sensitivity-check (MK-51)", () => {
  it("sends a file holding an array as the items", () => {
    const items = [{ id: "i1", title: "Kids rain jacket", brand: "Christian Dior" }];
    expect(sensitivityBody(p("--file", file(items)))).toEqual({ items });
  });

  it("sends an object as written, with the property and the locale", () => {
    const body = { events: [{ eventName: "message_sent", attributes: { note: "my diabetes" } }] };
    const a = p("--data", JSON.stringify(body), "--property", "p1", "--locale", "de");
    expect(sensitivityBody(a)).toEqual({ ...body, propertyId: "p1", locale: "de" });
  });

  it("refuses a missing, broken or empty body", () => {
    expect(() => sensitivityBody(p())).toThrow(/usage/);
    expect(() => sensitivityBody(p("--data", "{nope"))).toThrow(/must hold JSON/);
    expect(() => sensitivityBody(p("--data", "{}"))).toThrow(/array or an object/);
  });
});
