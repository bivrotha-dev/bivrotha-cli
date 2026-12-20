import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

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
    text: async () => JSON.stringify({ changed: true }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
};
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env,
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("events send --non-interactive (MK-22)", () => {
  it("sends interactive false, and nothing without the flag", async () => {
    calls.length = 0;
    expect(
      await bv(["events", "send", "invoice_synced", "--subject", "u1", "--non-interactive"]),
    ).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).toMatchObject({ eventName: "invoice_synced", interactive: false });
    calls.length = 0;
    expect(await bv(["events", "send", "page_view", "--subject", "u1"])).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).not.toHaveProperty("interactive");
  });
});
