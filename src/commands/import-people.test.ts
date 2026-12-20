import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};
const PROPERTY = "4e2d1c0b-9a8f-4e7d-b6c5-a4b3c2d1e0f9";

interface Call {
  method: string;
  url: URL;
  body?: unknown;
  text?: string;
}

/** A fetch that plays the management API and the edge for an import run. */
function cli(opts: { rejected?: number } = {}) {
  const calls: Call[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const isJson = !u.pathname.endsWith("/rows");
    calls.push({
      method,
      url: u,
      ...(init?.body && isJson ? { body: JSON.parse(init.body) } : {}),
      ...(init?.body && !isJson ? { text: init.body } : {}),
    });
    let out: unknown = {};
    if (method === "POST" && u.pathname.endsWith("/api/v1/imports"))
      out = { id: "run-1", mode: "upload" };
    else if (method === "GET" && u.pathname.endsWith("/api/v1/imports/run-1"))
      out = { status: "running", format: "ndjson", cursorRow: 0, propertyId: PROPERTY };
    else if (u.pathname.endsWith("/rows")) {
      const n = (init?.body ?? "").trim().split("\n").length;
      out = {
        read: n,
        accepted: n - (opts.rejected ?? 0),
        duplicate: 0,
        quarantined: 0,
        rejected: opts.rejected ?? 0,
        anonymous: 0,
      };
    } else if (method === "PUT" && u.pathname.endsWith("/identity/external"))
      out = { saved: (JSON.parse(init?.body ?? "{}") as { mappings: unknown[] }).mappings.length };
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify(out),
    };
  };
  const out: string[] = [];
  const err: string[] = [];
  const bv = (argv: string[]) =>
    run(
      argv,
      { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) },
      {
        env: {
          BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
          CI: "1",
          BIVROTHA_TOKEN: "t",
          BIVROTHA_ORG: "o1",
          BIVROTHA_PROPERTY_ID: PROPERTY,
          BIVROTHA_API_KEY: "bvk_x",
        },
        secrets,
        tty: false,
        fetch: f as unknown as typeof fetch,
      },
    );
  return { bv, calls, out, err };
}

const file = (name: string, text: string) => {
  const p = join(mkdtempSync(join(tmpdir(), "bv-ip-")), name);
  writeFileSync(p, text);
  return p;
};
const people = [
  JSON.stringify({
    $distinct_id: "d1",
    $properties: { $email: "a@b.co", plan: "pro", $last_seen: "2026-12-18T00:00:00Z" },
  }),
  JSON.stringify({ $distinct_id: "d2", $properties: { plan: "free" } }),
].join("\n");

describe("import <tool> people (IN-66)", () => {
  it("refuses to run without a purpose: consent is never defaulted", async () => {
    const c = cli();
    expect(await c.bv(["import", "mixpanel", "people", file("p.ndjson", people)])).toBe(EXIT.USAGE);
    expect(c.err.join("")).toContain("--purpose");
    expect(c.calls).toEqual([]);
  });

  it("--dry-run reports what it would send and calls nothing", async () => {
    const c = cli();
    expect(
      await c.bv([
        "import",
        "mixpanel",
        "people",
        file("p.ndjson", people),
        "--purpose",
        "analytics",
        "--dry-run",
        "-o",
        "json",
      ]),
    ).toBe(EXIT.OK);
    expect(c.calls).toEqual([]);
    expect(JSON.parse(c.out.join(""))).toMatchObject({
      dryRun: true,
      people: 2,
      wouldSend: 2,
      wouldMap: 2,
      skipped: [],
    });
  });

  it("sends the traits through an import run and maps the ids under the tool's namespace", async () => {
    const c = cli();
    const code = await c.bv([
      "import",
      "mixpanel",
      "people",
      file("p.ndjson", people),
      "--purpose",
      "analytics",
      "-o",
      "json",
    ]);
    expect(code).toBe(EXIT.OK);
    const create = c.calls.find(
      (x) => x.method === "POST" && x.url.pathname.endsWith("/api/v1/imports"),
    );
    expect(create?.body).toMatchObject({
      propertyId: PROPERTY,
      upload: true,
      format: "ndjson",
      effects: "profile_only",
    });
    const rows = c.calls.find((x) => x.url.pathname.endsWith("/rows"));
    const events = (rows?.text ?? "")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      eventName: "identify",
      purposes: ["analytics"],
      attributes: { email: "a@b.co", plan: "pro" },
      subject: { propertyIdScoped: "d1" },
    });
    expect(c.calls.some((x) => x.url.pathname.endsWith("/complete"))).toBe(true);
    const put = c.calls.find((x) => x.method === "PUT");
    expect(put?.body).toEqual({
      mappings: [
        { namespace: "mixpanel", externalId: "d1", subject: "d1", verified: true },
        { namespace: "mixpanel", externalId: "d2", subject: "d2", verified: true },
      ],
    });
    expect(JSON.parse(c.out.join(""))).toMatchObject({
      people: 2,
      traitsSent: 2,
      mappings: 2,
      importId: "run-1",
      skipped: [],
    });
  });

  it("--account-ids and --namespace change the subject and the namespace; a purposes column wins", async () => {
    const c = cli();
    const text = JSON.stringify({ userId: "u1", traits: { plan: "pro", consent: "advertising" } });
    expect(
      await c.bv([
        "import",
        "segment",
        "people",
        file("p.ndjson", text),
        "--purpose-column",
        "consent",
        "--account-ids",
        "--namespace",
        "legacy",
        "-o",
        "json",
      ]),
    ).toBe(EXIT.OK);
    expect(
      (c.calls.find((x) => x.method === "PUT")?.body as { mappings: unknown[] })?.mappings,
    ).toEqual([{ namespace: "legacy", externalId: "u1", subject: "account:u1", verified: true }]);
    const rows = c.calls.find((x) => x.url.pathname.endsWith("/rows"));
    expect(JSON.parse((rows?.text ?? "").trim())).toMatchObject({
      purposes: ["advertising"],
      subject: { accountId: "u1" },
      attributes: { plan: "pro" },
    });
  });

  it("exits 2 and prints the result when the edge rejected rows", async () => {
    const c = cli({ rejected: 1 });
    expect(
      await c.bv([
        "import",
        "mixpanel",
        "people",
        file("p.ndjson", people),
        "--purpose",
        "analytics",
        "-o",
        "json",
      ]),
    ).toBe(EXIT.USAGE);
    expect(JSON.parse(c.out.join(""))).toMatchObject({ rejected: 1, traitsSent: 1 });
  });
});

describe("import <tool> merges (IN-66)", () => {
  it("posts one alias per pair and lists the rows it skipped", async () => {
    const c = cli();
    const rows = [
      JSON.stringify({ type: "alias", previousId: "a1", userId: "u1" }),
      JSON.stringify({ type: "alias", userId: "u2" }),
    ].join("\n");
    expect(await c.bv(["import", "segment", "merges", file("m.ndjson", rows), "-o", "json"])).toBe(
      EXIT.OK,
    );
    const posts = c.calls.filter((x) => x.url.pathname.endsWith("/identity/alias"));
    expect(posts.map((x) => x.body)).toEqual([
      { property: PROPERTY, anonymousId: "a1", accountId: "u1" },
    ]);
    expect(JSON.parse(c.out.join(""))).toMatchObject({
      pairs: 1,
      merged: 1,
      skipped: [{ row: 2 }],
    });
  });
});

describe("import <tool> cohorts (IN-66)", () => {
  it("writes config as code, a members file per static audience and the report", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-co-"));
    const cohorts = join(dir, "cohorts.json");
    writeFileSync(
      cohorts,
      JSON.stringify({
        cohorts: [
          {
            id: "c1",
            name: "Pros",
            definition: { type: "property", prop: "plan", op: "is", values: ["pro"] },
          },
          { id: "c2", name: "Funnel", definition: { type: "funnel" } },
        ],
      }),
    );
    const members = join(dir, "members.csv");
    writeFileSync(members, "cohort_id,user_id\nc2,u1\nc2,u2\n");
    const out = join(dir, "bivrotha.json");
    const c = cli();
    expect(
      await c.bv([
        "import",
        "amplitude",
        "cohorts",
        cohorts,
        "--out",
        out,
        "--members",
        members,
        "-o",
        "json",
      ]),
    ).toBe(EXIT.OK);
    const config = JSON.parse(readFileSync(out, "utf8")) as {
      audiences: Record<string, unknown>[];
    };
    expect(config.audiences.map((a) => a.name)).toEqual(["pros", "funnel"]);
    expect(config.audiences[1]).toMatchObject({ kind: "static" });
    expect(readFileSync(join(dir, "funnel.members.csv"), "utf8")).toBe("subject\nu1\nu2\n");
    expect(JSON.parse(c.out.join(""))).toMatchObject({
      audiences: 2,
      rule: 1,
      static: 1,
      memberFiles: [{ audience: "funnel", people: 2 }],
    });
    expect(c.calls).toEqual([]);
  });

  it("says when a static audience has no members", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-co-"));
    const cohorts = join(dir, "c.json");
    writeFileSync(cohorts, JSON.stringify([{ id: 1, name: "List", is_static: true }]));
    const c = cli();
    expect(await c.bv(["import", "posthog", "cohorts", cohorts, "-o", "json"])).toBe(EXIT.OK);
    expect(c.out.join("")).toContain("no --members file");
  });
});
