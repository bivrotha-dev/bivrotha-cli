import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { sampleEvent } from "./destination-preview.ts";

const mem = (): Secrets => {
  const m: Record<string, string> = {};
  return {
    kind: "memory",
    get: (k) => m[k],
    set: (k, v) => {
      m[k] = v;
    },
    delete: (k) => void delete m[k],
  };
};
const calls: { method: string; url: string; body?: unknown }[] = [];
const f = (async (url: string, init?: { method?: string; body?: string }) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    ...(init?.body ? { body: JSON.parse(init.body) } : {}),
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ requests: [], warnings: [], skipped: null }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("destinations preview (IN-24)", () => {
  it("posts the sample event of a file, or of inline JSON, to the preview route", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-preview-"));
    const file = join(dir, "event.json");
    writeFileSync(file, JSON.stringify({ name: "order_completed", attributes: { total: 5 } }));
    calls.length = 0;
    expect(await bv(["destinations", "preview", "d1", "--event", file])).toBe(EXIT.OK);
    expect(calls.at(-1)?.method).toBe("POST");
    expect(new URL(String(calls.at(-1)?.url)).pathname).toBe("/api/v1/destinations/d1/preview");
    expect(calls.at(-1)?.body).toEqual({
      event: { name: "order_completed", attributes: { total: 5 } },
    });
    expect(await bv(["destinations", "preview", "d1", "--event", '{"event":{"name":"x"}}'])).toBe(
      EXIT.OK,
    );
    expect(calls.at(-1)?.body).toEqual({ event: { name: "x" } });
  });

  it("without --event previews the synthetic event; without an id it is a usage error", async () => {
    calls.length = 0;
    expect(await bv(["destinations", "preview", "d1"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).toEqual({});
    expect(await bv(["destinations", "preview"])).toBe(EXIT.USAGE);
  });

  it("refuses an event that is not an object with a name", () => {
    expect(() => sampleEvent("[1]")).toThrow(/object with a "name"/);
    expect(() => sampleEvent('{"attributes":{}}')).toThrow(/name/);
    expect(() => sampleEvent("{nope")).toThrow(/JSON/);
  });
});
