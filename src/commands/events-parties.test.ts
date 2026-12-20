import { describe, expect, it } from "vitest";
import { run } from "../cli.ts";

// MK-63: `events send --party role=subject` names the other people an event is about.
const deps = (f: typeof fetch) => ({
  env: {
    BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
    CI: "1",
    BIVROTHA_PROPERTY_ID: "p1",
    BIVROTHA_API_KEY: "bvk_x",
  },
  secrets: { kind: "memory" as const, get: () => undefined, set: () => {}, delete: () => {} },
  tty: false,
  fetch: f,
});
const reply = (body: unknown) =>
  ({
    ok: true,
    status: 202,
    headers: { get: () => "application/json" },
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as unknown;
const send = async (argv: string[]) => {
  const bodies: Record<string, unknown>[] = [];
  const f = (async (_u: string, init?: { body?: string }) => {
    bodies.push(JSON.parse(init?.body ?? "{}"));
    return reply({ accepted: 1, events: [] });
  }) as unknown as typeof fetch;
  const o: string[] = [];
  const e: string[] = [];
  const io = { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) };
  const code = await run(["events", "send", "order_completed", ...argv, "--json"], io, deps(f));
  return { code, body: bodies[0], err: e.join("") };
};

describe("events send --party", () => {
  it("sends each party under its role and leaves the event's subject to the first", async () => {
    const r = await send(["--party", "seller=account:s1", "--party", "buyer=anon:b1"]);
    expect(r.code).toBe(0);
    expect(r.body?.parties).toEqual([
      { role: "seller", subject: { accountId: "s1" } },
      { role: "buyer", subject: { propertyIdScoped: "b1" } },
    ]);
    expect(r.body).not.toHaveProperty("subject");
  });
  it("keeps the subject it is given", async () => {
    const r = await send([
      "--subject",
      "b1",
      "--party",
      "buyer=b1",
      "--party",
      "seller=account:s1",
    ]);
    expect(r.body?.subject).toMatchObject({ propertyIdScoped: "b1" });
  });
  it("sends none unless asked", async () => {
    const r = await send(["--subject", "s1"]);
    expect(r.body).not.toHaveProperty("parties");
  });
  it("refuses a bad role, a repeated role and more than four", async () => {
    expect((await send(["--party", "Seller=account:s1"])).code).not.toBe(0);
    expect(
      (await send(["--party", "seller=account:s1", "--party", "seller=account:s2"])).code,
    ).not.toBe(0);
    const five = ["a", "b", "c", "d", "e"].flatMap((r) => ["--party", `${r}=account:${r}`]);
    expect((await send(five)).code).not.toBe(0);
  });
});
