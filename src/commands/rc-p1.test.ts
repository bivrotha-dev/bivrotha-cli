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
const calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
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
    text: async () => JSON.stringify({ items: [] }),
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

describe("recommend --context and --consent (RC-2)", () => {
  it("sends the lookalike context and consent in the body", async () => {
    calls.length = 0;
    const code = await bv([
      "recommend",
      "u1",
      "--catalog",
      "shop",
      "--strategy",
      "lookalike",
      "--context",
      '{"localHour":21,"utm":{"source":"google"}}',
      "--consent",
      "personalization_site,analytics",
    ]);
    expect(code).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).toMatchObject({
      subject: "u1",
      catalog: "shop",
      strategy: "lookalike",
      context: { localHour: 21, utm: { source: "google" } },
      consent: { purposes: ["personalization_site", "analytics"] },
    });
  });

  it("a visitor with no subject needs only --context", async () => {
    calls.length = 0;
    expect(
      await bv(["recommend", "--slot", "pdp", "--context", '{"referrer":"https://x.test/"}']),
    ).toBe(EXIT.OK);
    expect(calls.at(-1)?.body).not.toHaveProperty("subject");
    expect(calls.at(-1)?.body).toMatchObject({
      slot: "pdp",
      context: { referrer: "https://x.test/" },
    });
  });

  it("a context that is not a JSON object is a usage error that calls nothing", async () => {
    calls.length = 0;
    for (const bad of ["not json", "[1]", "5"])
      expect(await bv(["recommend", "u1", "--slot", "pdp", "--context", bad])).toBe(EXIT.USAGE);
    expect(await bv(["recommend", "u1", "--slot", "pdp", "--consent", ","])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });

  it("without --context a subject is still required", async () => {
    calls.length = 0;
    expect(await bv(["recommend", "--slot", "pdp"])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });
});
