import { describe, expect, it } from "vitest";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};

function cli(answer: unknown) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(answer),
    };
  };
  const io = { out: () => undefined, err: () => undefined };
  const bv = (argv: string[]) =>
    run(argv, io, {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_TOKEN: "t",
        BIVROTHA_ORG: "o1",
      },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, calls };
}

const AUD = "aud1";
const ATT = "att1";

describe("audience-destinations (AJ-29)", () => {
  it("attaches with the typed body", async () => {
    const c = cli({ id: ATT });
    const data = JSON.stringify({
      type: "destination",
      destinationId: "d1",
      config: { list_id: "5" },
    });
    await c.bv(["audience-destinations", "attach", AUD, "--data", data, "-o", "json"]);
    expect(c.calls[0]?.method).toBe("POST");
    expect(c.calls[0]?.url).toContain(`/api/v1/audiences/${AUD}/destinations`);
    expect(JSON.parse(String(c.calls[0]?.body))).toMatchObject({
      type: "destination",
      destinationId: "d1",
    });
  });

  it("reads the status of one attachment or of all of them", async () => {
    const c = cli({});
    await c.bv(["audience-destinations", "status", AUD, ATT, "-o", "json"]);
    await c.bv(["audience-destinations", "status", AUD, "-o", "json"]);
    expect(c.calls[0]?.method).toBe("GET");
    expect(c.calls[0]?.url).toContain(`/audiences/${AUD}/destinations/${ATT}`);
    expect(c.calls[1]?.url).toMatch(new RegExp(`/audiences/${AUD}/destinations(\\?|$)`));
  });

  it("pauses, resumes and syncs one attachment", async () => {
    const c = cli({});
    await c.bv(["audience-destinations", "pause", AUD, ATT, "-o", "json"]);
    await c.bv(["audience-destinations", "resume", AUD, ATT, "-o", "json"]);
    await c.bv(["audience-destinations", "sync", AUD, ATT, "-o", "json"]);
    expect(c.calls.map((x) => x.method)).toEqual(["PATCH", "PATCH", "POST"]);
    expect(JSON.parse(String(c.calls[0]?.body))).toEqual({ enabled: false });
    expect(JSON.parse(String(c.calls[1]?.body))).toEqual({ enabled: true });
    expect(c.calls[2]?.url).toContain(`/destinations/${ATT}/sync`);
  });

  it("detaches, and with --remove empties the list at the destination first", async () => {
    const c = cli({ ok: true });
    await c.bv(["audience-destinations", "detach", AUD, ATT, "-o", "json"]);
    const argv = ["audience-destinations", "detach", AUD, ATT, "--remove", "--group", "eu"];
    await c.bv([...argv, "-o", "json"]);
    expect(c.calls[0]?.method).toBe("DELETE");
    expect(c.calls[0]?.url).not.toContain("remove=");
    expect(c.calls[1]?.url).toContain("remove=true");
    expect(c.calls[1]?.url).toContain("group=eu");
  });
});
