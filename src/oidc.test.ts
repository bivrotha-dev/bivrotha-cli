import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "./cli.ts";
import { claimsOf, createBody } from "./commands/service-account-federations.ts";
import type { Secrets } from "./ctx.ts";
import { exchangeIdentityToken, identityToken, oidcOn } from "./oidc.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const API = "https://app.test";
const ID_TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvIn0.c2ln";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** A fake of the runner's token endpoint and the Bivrotha API; `refuse` makes the exchange fail. */
function fake(o: { refuse?: boolean } = {}) {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as object));
    calls.push({
      url,
      method: init?.method ?? "GET",
      headers: headers as Record<string, string>,
      body: String(init?.body ?? ""),
    });
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.startsWith("https://runner.test/token")) return json({ value: ID_TOKEN });
    if (url === `${API}/api/v1/oauth/token`)
      return o.refuse
        ? json({ error: "invalid_grant", error_description: "not accepted" }, 401)
        : json({
            access_token: "bvpat_short",
            token_type: "Bearer",
            expires_in: 900,
            issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
          });
    if (url.startsWith(`${API}/api/v1/orgs`)) return json([{ id: ORG, name: "acme" }]);
    if (url.includes("/service-accounts")) return json([]);
    return json({ error: "not_found" }, 404);
  }) as typeof fetch;
  return { f, calls };
}

function memorySecrets(): Secrets & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    kind: "memory",
    map,
    get: (k) => map.get(k),
    set: (k, v) => void map.set(k, v),
    delete: (k) => void map.delete(k),
  };
}

async function cli(argv: string[], env: Record<string, string>, f: typeof fetch) {
  const dir = mkdtempSync(join(tmpdir(), "bv-oidc-"));
  const secrets = memorySecrets();
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(
    argv,
    { out: (s) => void out.push(s), err: (s) => void err.push(s) },
    { env: { BIVROTHA_CONFIG_DIR: dir, CI: "1", ...env }, dir, secrets, tty: false, fetch: f },
  );
  return { code, out: out.join(""), err: err.join(""), secrets, dir };
}

describe("identity token (DX-64)", () => {
  const f = fake().f;
  it("reads a file first, then BIVROTHA_OIDC_TOKEN, then the runner's endpoint", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "bv-oidc-")), "id.jwt");
    writeFileSync(file, "from-file\n");
    const env = {
      BIVROTHA_OIDC_TOKEN: "from-env",
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://runner.test/token?api=1",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "rt",
    };
    expect(await identityToken(env, f, { audience: "bivrotha", file })).toBe("from-file");
    expect(await identityToken(env, f, { audience: "bivrotha" })).toBe("from-env");
    const { BIVROTHA_OIDC_TOKEN: _x, ...runner } = env;
    const k = fake();
    expect(await identityToken(runner, k.f, { audience: "my-aud" })).toBe(ID_TOKEN);
    expect(k.calls[0]?.url).toBe("https://runner.test/token?api=1&audience=my-aud");
    expect(k.calls[0]?.headers.authorization).toBe("Bearer rt");
  });

  it("says what to do when the job cannot request one", async () => {
    await expect(identityToken({}, f, { audience: "bivrotha" })).rejects.toThrow(/id-token: write/);
  });

  it("BIVROTHA_OIDC is on for 1 and true", () => {
    expect(oidcOn({ BIVROTHA_OIDC: "1" })).toBe(true);
    expect(oidcOn({ BIVROTHA_OIDC: "TRUE" })).toBe(true);
    expect(oidcOn({ BIVROTHA_OIDC: "0" })).toBe(false);
    expect(oidcOn({})).toBe(false);
  });
});

describe("token exchange from the CLI (DX-64)", () => {
  it("posts the grant with the identity token and the org", async () => {
    const k = fake();
    const x = await exchangeIdentityToken(k.f, `${API}/`, ORG, ID_TOKEN);
    expect(x).toEqual({ token: "bvpat_short", expiresIn: 900 });
    const form = new URLSearchParams(k.calls[0]?.body);
    expect(Object.fromEntries(form)).toEqual({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: ID_TOKEN,
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      org_id: ORG,
    });
  });

  it("a refusal is an auth error that names the federation to check", async () => {
    await expect(
      exchangeIdentityToken(fake({ refuse: true }).f, API, ORG, ID_TOKEN),
    ).rejects.toMatchObject({ code: 3, message: expect.stringContaining("invalid_grant") });
  });
});

describe("login --oidc and BIVROTHA_OIDC (DX-64)", () => {
  const env = { BIVROTHA_OIDC_TOKEN: ID_TOKEN };

  it("login --oidc keeps the short-lived token for the next command", async () => {
    const k = fake();
    const r = await cli(["login", "--oidc", "--org", ORG, "--api", API], env, k.f);
    expect(r.code).toBe(0);
    expect(r.secrets.map.get("token:default")).toBe("bvpat_short");
    const cfg = JSON.parse(readFileSync(join(r.dir, "config.json"), "utf8"));
    expect(cfg.profiles.default).toMatchObject({ apiUrl: API, org: ORG });
    expect(r.err).toContain("expires in 900s");
    expect(r.out + r.err).not.toContain("bvpat_short");
  });

  it("--print-token prints it and keeps nothing", async () => {
    const argv = ["login", "--oidc", "--org", ORG, "--api", API, "--print-token"];
    const r = await cli(argv, env, fake().f);
    expect(r.out).toBe("bvpat_short\n");
    expect(r.secrets.map.size).toBe(0);
  });

  it("asks for the org, and exits 3 when the exchange is refused", async () => {
    expect((await cli(["login", "--oidc", "--api", API], env, fake().f)).code).toBe(2);
    const refusing = fake({ refuse: true }).f;
    const r = await cli(["login", "--oidc", "--org", ORG, "--api", API], env, refusing);
    expect(r.code).toBe(3);
    expect(r.err).toContain("invalid_grant");
  });

  it("masks both tokens in a GitHub Actions log", async () => {
    const r = await cli(
      ["login", "--oidc", "--org", ORG, "--api", API],
      { ...env, GITHUB_ACTIONS: "true" },
      fake().f,
    );
    expect(r.err).toContain(`::add-mask::${ID_TOKEN}`);
    expect(r.err).toContain("::add-mask::bvpat_short");
  });

  it("BIVROTHA_OIDC=1 signs in for one command, in memory", async () => {
    const k = fake();
    const r = await cli(
      ["service-accounts", "federations", "list", "sa1"],
      { ...env, BIVROTHA_OIDC: "1", BIVROTHA_ORG: ORG, BIVROTHA_API_URL: API },
      k.f,
    );
    expect(r.code).toBe(0);
    const list = k.calls.find((c) => c.url.includes("/federations"));
    expect(list?.headers.authorization).toBe("Bearer bvpat_short");
    expect(r.secrets.map.size).toBe(0);
  });

  it("an explicit token wins over BIVROTHA_OIDC, and offline commands never exchange", async () => {
    const k = fake();
    const mine = { BIVROTHA_ORG: ORG, BIVROTHA_API_URL: API, BIVROTHA_TOKEN: "mine" };
    await cli(["whoami"], { ...env, BIVROTHA_OIDC: "1", ...mine }, k.f);
    expect(k.calls.some((c) => c.url.endsWith("/oauth/token"))).toBe(false);
    const j = fake();
    await cli(["schema-of", "plan"], { ...env, BIVROTHA_OIDC: "1" }, j.f);
    expect(j.calls).toEqual([]);
  });
});

describe("service-accounts federations (DX-64)", () => {
  const base = ["service-accounts", "federations"];
  const e = { BIVROTHA_TOKEN: "t", BIVROTHA_ORG: ORG, BIVROTHA_API_URL: API };

  it("create sends the rule", async () => {
    const k = fake();
    const r = await cli(
      [
        ...base,
        "create",
        "sa1",
        "--issuer",
        "https://token.example.test",
        "--audience",
        "bivrotha",
        "--subject-pattern",
        "repo:acme/*:ref:refs/heads/main",
        "--claim",
        "environment=prod",
        "--max-ttl-seconds",
        "600",
      ],
      e,
      k.f,
    );
    expect(r.code).toBe(0);
    const post = k.calls.find((c) => c.method === "POST");
    expect(post?.url).toContain("/api/v1/service-accounts/sa1/federations");
    expect(JSON.parse(post?.body ?? "{}")).toEqual({
      issuer: "https://token.example.test",
      audience: "bivrotha",
      subjectPattern: "repo:acme/*:ref:refs/heads/main",
      claimConditions: { environment: "prod" },
      maxTtlSeconds: 600,
    });
  });

  it("delete names the federation, list and the generic resource still work", async () => {
    const k = fake();
    expect((await cli([...base, "delete", "sa1", "f1"], e, k.f)).code).toBe(0);
    const del = k.calls.find((c) => c.method === "DELETE");
    expect(del?.url).toContain("/service-accounts/sa1/federations/f1");
    expect((await cli([...base, "list", "sa1"], e, k.f)).code).toBe(0);
    expect((await cli(["service-accounts", "list"], e, k.f)).code).toBe(0);
  });

  it("refuses a rule without the three required flags and a bad claim", () => {
    expect(() => claimsOf(["x"])).toThrow(/name=value/);
    expect(claimsOf(["a=b=c"])).toEqual({ a: "b=c" });
    const empty = { args: { pos: [], flags: new Map(), all: new Map() } } as never;
    expect(() => createBody(empty)).toThrow(/usage/);
  });
});
