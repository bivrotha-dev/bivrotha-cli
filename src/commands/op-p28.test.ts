import { describe, expect, it } from "vitest";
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

/** Records calls; answers 200 with `body` for every request. */
function rec(body: unknown = {}) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      method: init?.method ?? "GET",
      url,
      ...(init?.body ? { body: JSON.parse(init.body) } : {}),
    });
    const text = JSON.stringify(body);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const io = () => {
  const o: string[] = [];
  return { o, io: { out: (s: string) => void o.push(s), err: () => undefined } };
};

const deps = (f: typeof fetch) => ({
  env: {
    BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
    BIVROTHA_TOKEN: "t",
    BIVROTHA_API_URL: "https://api.test",
    BIVROTHA_ORG: "00000000-0000-0000-0000-000000000001",
    CI: "1",
  },
  secrets: mem(),
  tty: false,
  fetch: f,
});

const WID = "11111111-1111-4111-8111-111111111111";
const DID = "22222222-2222-4222-8222-222222222222";

describe("webhooks redeliver and delivery (OP-86)", () => {
  it("sends one delivery again", async () => {
    const { f, calls } = rec({ id: DID });
    expect(await run(["webhooks", "redeliver", WID, DID], io().io, deps(f))).toBe(0);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toContain(`/api/v1/webhooks/${WID}/deliveries/${DID}/redeliver`);
  });

  it("sends the dead deliveries of a window again, after an outage", async () => {
    const { f, calls } = rec({ queued: 3, nextSince: null });
    const since = ["--since", "2026-12-18T00:00:00Z", "--status", "dead"];
    const args = ["webhooks", "redeliver", WID, ...since];
    expect(await run(args, io().io, deps(f))).toBe(0);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toContain(`/api/v1/webhooks/${WID}/deliveries/redeliver`);
    expect(calls[0]?.body).toEqual({ since: "2026-12-18T00:00:00Z", status: "dead" });
  });

  it("wants a delivery id or a window, not both and not neither", async () => {
    const { f, calls } = rec();
    expect(await run(["webhooks", "redeliver", WID], io().io, deps(f))).toBe(2);
    const both = ["webhooks", "redeliver", WID, DID, "--since", "2026-12-18T00:00:00Z"];
    expect(await run(both, io().io, deps(f))).toBe(2);
    expect(calls).toHaveLength(0);
  });

  it("reads one delivery with its payload", async () => {
    const { f, calls } = rec({ id: DID, payload: {} });
    expect(await run(["webhooks", "delivery", WID, DID], io().io, deps(f))).toBe(0);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toContain(`/api/v1/webhooks/${WID}/deliveries/${DID}`);
  });
});

describe("meta outbound (OP-87)", () => {
  it("lists the addresses, and the announced ones with their date, without a login", async () => {
    const { f, calls } = rec({
      addresses: ["203.0.113.10/32"],
      userAgents: { webhooks: "BivrothaWebhooks/1" },
      updatedAt: null,
      nextChange: { at: "2027-02-01T00:00:00.000Z", addresses: ["203.0.113.20/32"] },
    });
    const out = io();
    expect(await run(["meta", "outbound", "-o", "json"], out.io, deps(f))).toBe(0);
    expect(calls[0]?.url).toBe("https://api.test/api/v1/meta/outbound-addresses");
    const printed = JSON.parse(out.o.join(""));
    expect(printed.items).toEqual([
      { address: "203.0.113.10/32", applies: "now" },
      { address: "203.0.113.20/32", applies: "from 2027-02-01T00:00:00.000Z" },
    ]);
  });

  it("needs the sub-command", async () => {
    const { f } = rec();
    expect(await run(["meta"], io().io, deps(f))).toBe(2);
  });
});
