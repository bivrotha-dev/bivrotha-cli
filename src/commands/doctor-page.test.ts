import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { resolveCtx } from "../ctx.ts";
import type { Check } from "./doctor.ts";
import {
  checkPage,
  findEndpoint,
  findSdk,
  inlineHashes,
  type Manifest,
  type PageScript,
  type Preflight,
  pageChecks,
  parseCsp,
  sourceAllows,
} from "./doctor-page.ts";

const EDGE = "https://edge.bivrotha.com";
const PAGE = "https://shop.example/";
const CDN = "https://cdn.example/npm/@bivrotha/sdk";
const SRI = "sha384-AAAAfresh";
const MANIFEST: Manifest = {
  version: "0.4.0",
  files: { "bivrotha.global.js": { integrity: SRI } },
};
const tag = (integrity = SRI, version = "0.4.0") =>
  `<script src="${CDN}@${version}/dist/bivrotha.global.js"${integrity ? ` integrity="${integrity}"` : ""} crossorigin="anonymous"></script>`;
// what loaderSnippet() of @bivrotha/sdk/loader writes
const SNIPPET_BODY = `!function(w,d){var b=w["bv"]=w["bv"]||function(){(b.q=b.q||[]).push(arguments)};b.q=b.q||[];b("init",{"propertyKey":"bvp_public123"});function L(v,i){var s=d.createElement("script");s.async=1;s.src="${CDN}"+"@"+v+"/dist/bivrotha.global.js";s.integrity=i;s.crossOrigin="anonymous";d.head.appendChild(s)}L("0.4.0","${SRI}")}(window,document);`;
const snippet = (nonce = "") =>
  `<script${nonce ? ` nonce="${nonce}"` : ""}>${SNIPPET_BODY}</script>`;
const page = (head: string) => `<!doctype html><html><head>${head}</head><body></body></html>`;

interface Extra {
  scripts?: PageScript[];
  manifest?: Manifest | string;
  preflight?: Preflight | null;
  reportOnly?: boolean;
}
function run(html: string, csp?: string, x: Extra = {}): Record<string, Check> {
  const header = x.reportOnly ? "content-security-policy-report-only" : "content-security-policy";
  const checks = pageChecks(
    html,
    csp === undefined ? {} : { [header]: csp },
    x.scripts ?? [],
    x.manifest ?? MANIFEST,
    {
      url: PAGE,
      edgeUrl: EDGE,
      preflight:
        x.preflight === null
          ? undefined
          : (x.preflight ?? {
              url: `${EDGE}/v1/batch`,
              status: 204,
              allowOrigin: "https://shop.example",
            }),
    },
  );
  return Object.fromEntries(checks.map((c) => [c.check, c]));
}

describe("doctor --url: Content-Security-Policy (DX-58)", () => {
  it("parses directives and matches sources the way a browser does", () => {
    expect(parseCsp("default-src 'self'; connect-src 'self' https://a.example;;")).toEqual(
      new Map([
        ["default-src", ["'self'"]],
        ["connect-src", ["'self'", "https://a.example"]],
      ]),
    );
    const self = new URL(PAGE);
    const ok = (src: string, target: string) => sourceAllows(src, new URL(target), self);
    expect(ok("'self'", "https://shop.example/v1/batch")).toBe(true);
    expect(ok("'self'", `${EDGE}/v1/batch`)).toBe(false);
    expect(ok("https://edge.bivrotha.com", `${EDGE}/v1/batch`)).toBe(true);
    expect(ok("edge.bivrotha.com", `${EDGE}/v1/batch`)).toBe(true);
    expect(ok("*.bivrotha.com", `${EDGE}/v1/batch`)).toBe(true);
    expect(ok("*.bivrotha.com", "https://bivrotha.com/v1/batch")).toBe(false);
    expect(ok("https:", `${EDGE}/v1/batch`)).toBe(true);
    expect(ok("*", `${EDGE}/v1/batch`)).toBe(true);
    expect(ok("'none'", `${EDGE}/v1/batch`)).toBe(false);
    expect(ok("https://edge.bivrotha.com:8443", `${EDGE}/v1/batch`)).toBe(false);
    expect(ok("https://edge.bivrotha.com:*", "https://edge.bivrotha.com:8443/x")).toBe(true);
    expect(ok("https://edge.bivrotha.com/v1/", `${EDGE}/v1/batch`)).toBe(true);
    expect(ok("https://edge.bivrotha.com/other/", `${EDGE}/v1/batch`)).toBe(false);
    expect(ok("http://edge.bivrotha.com", `${EDGE}/v1/batch`)).toBe(true);
    expect(ok("https://edge.bivrotha.com", "http://edge.bivrotha.com/v1/batch")).toBe(false);
  });

  it("fails a connect-src that blocks the edge and names the origin", () => {
    const blocked = run(page(tag()), "default-src 'self'; connect-src 'self'");
    expect(blocked["csp connect"]).toMatchObject({ status: "fail" });
    expect(blocked["csp connect"]?.detail).toContain(EDGE);
    expect(run(page(tag()), `connect-src 'self' ${EDGE}`)["csp connect"]?.status).toBe("pass");
    // no connect-src: default-src decides
    expect(run(page(tag()), "default-src 'self'")["csp connect"]?.status).toBe("fail");
    expect(run(page(tag()), "script-src 'self'")["csp connect"]?.status).toBe("pass");
    expect(run(page(tag()))["csp connect"]?.status).toBe("pass");
    // a report-only policy blocks nothing
    const ro = run(page(tag()), "connect-src 'self'", { reportOnly: true });
    expect(ro["csp connect"]?.status).toBe("warn");
    expect(ro["csp connect"]?.detail).toContain("report-only");
    // a policy in a meta tag counts like the header
    const meta = `<meta http-equiv="Content-Security-Policy" content="connect-src &#39;self&#39;">`;
    expect(run(page(meta + tag()))["csp connect"]?.status).toBe("fail");
    // every policy must allow: the second one blocks
    expect(run(page(tag()), `connect-src ${EDGE}, connect-src 'self'`)["csp connect"]?.status).toBe(
      "fail",
    );
  });

  it("checks the proxy the page names instead of the edge", () => {
    const html = page(`<script>bv("init",{propertyKey:"bvp_public123",proxy:"/bv"})</script>`);
    expect(findEndpoint(html, PAGE)).toBe("https://shop.example");
    expect(run(html, "connect-src 'self'")["csp connect"]?.status).toBe("pass");
    const far = page(`<script>init({ endpoint: "https://t.example.com" })</script>`);
    const r = run(far, `connect-src 'self' ${EDGE}`)["csp connect"];
    expect(r?.status).toBe("fail");
    expect(r?.detail).toContain("https://t.example.com");
  });

  it("checks script-src for the SDK tag and for the inline loader snippet", () => {
    const blocked = run(page(tag()), `script-src 'self'; connect-src ${EDGE}`)["csp script"];
    expect(blocked?.status).toBe("fail");
    expect(blocked?.detail).toContain("https://cdn.example");
    expect(run(page(tag()), "script-src 'self' https://cdn.example")["csp script"]?.status).toBe(
      "pass",
    );
    expect(run(page("<title>x</title>"), "script-src 'self'")["csp script"]?.status).toBe("skip");

    const sdk = findSdk(page(snippet()));
    expect(sdk).toMatchObject({ version: "0.4.0", integrity: SRI, inline: true, base: CDN });
    const hash = inlineHashes(SNIPPET_BODY)[0] ?? "";
    expect(hash).toMatch(/^'sha256-[A-Za-z0-9+/]{43}='$/);
    const inline = (csp: string, nonce = "") => run(page(snippet(nonce)), csp)["csp script"];
    expect(inline(`script-src 'self' https://cdn.example ${hash}`)?.status).toBe("pass");
    expect(inline("script-src 'self' https://cdn.example 'nonce-r4nd0m'", "r4nd0m")?.status).toBe(
      "pass",
    );
    expect(inline("script-src 'nonce-r4nd0m' 'strict-dynamic'", "r4nd0m")?.status).toBe("pass");
    expect(inline("script-src https://cdn.example 'unsafe-inline'")?.status).toBe("pass");
    // a nonce in the policy switches 'unsafe-inline' off, and this snippet carries no nonce
    const off = inline("script-src https://cdn.example 'unsafe-inline' 'nonce-other'");
    expect(off?.status).toBe("fail");
    expect(off?.detail).toContain(hash);
    // the snippet is allowed but the host it loads the SDK from is not
    expect(inline(`script-src 'self' ${hash}`)?.detail).toContain("https://cdn.example");
  });
});

describe("doctor --url: version, SRI, preflight and leaked keys (DX-58)", () => {
  it("compares the tag's integrity with the manifest of its version", () => {
    const fresh = run(page(tag()));
    expect(fresh["sdk version"]).toMatchObject({ status: "pass" });
    expect(fresh.sri).toMatchObject({ status: "pass" });
    const stale = run(page(tag("sha384-OLDstale")));
    expect(stale.sri?.status).toBe("fail");
    expect(stale.sri?.detail).toMatch(/stale hash.*sha384-OLDstale.*sha384-AAAAfresh/);
    expect(run(page(tag("")))?.sri?.status).toBe("warn");
    expect(run(page(snippet())).sri?.status).toBe("pass");
    // a range is not a pin
    const range = run(page(tag(SRI, "0.4")));
    expect(range["sdk version"]?.status).toBe("warn");
    expect(range["sdk version"]?.detail).toContain("pin an exact version");
    const other = run(page(tag()), undefined, { manifest: { ...MANIFEST, version: "0.4.1" } });
    expect(other["sdk version"]?.status).toBe("fail");
    const unread = run(page(tag()), undefined, { manifest: "status 404" });
    expect(unread["sdk version"]?.status).toBe("warn");
    expect(unread.sri?.status).toBe("skip");
    const none = run(page("<title>x</title>"));
    expect(none["sdk version"]?.status).toBe("skip");
    expect(none.sri?.status).toBe("skip");
  });

  it("passes a preflight that echoes the origin and fails a refused one", () => {
    expect(run(page(tag())).preflight?.status).toBe("pass");
    const star = { url: `${EDGE}/v1/batch`, status: 204, allowOrigin: "*" };
    expect(run(page(tag()), undefined, { preflight: star }).preflight?.status).toBe("pass");
    const refused = { url: `${EDGE}/v1/batch`, status: 403, allowOrigin: null };
    const r = run(page(tag()), undefined, { preflight: refused }).preflight;
    expect(r?.status).toBe("fail");
    expect(r?.detail).toContain("allowed origins");
    const down = { url: `${EDGE}/v1/batch`, error: "connect ECONNREFUSED" };
    expect(run(page(tag()), undefined, { preflight: down }).preflight?.status).toBe("fail");
    expect(run(page(tag()), undefined, { preflight: null }).preflight?.status).toBe("skip");
  });

  it("finds a secret key in a bundle and prints where, never the key", () => {
    const secret = `bvk_${"A1b2C3d4E5f6"}`;
    const scripts = [{ url: "https://shop.example/app.js", text: `${"x".repeat(10)}"${secret}"` }];
    const leak = run(page(tag()), undefined, { scripts })["secret leak"];
    expect(leak?.status).toBe("fail");
    expect(leak?.detail).toContain("https://shop.example/app.js at offset 11");
    expect(leak?.detail).not.toContain(secret);
    expect(run(page(`<script>var k="${secret}"</script>`))["secret leak"]?.status).toBe("fail");
    // the public key is meant to be on the page
    expect(run(page(snippet()))["secret leak"]?.status).toBe("pass");
  });
});

describe("doctor --url: fetching (DX-58)", () => {
  const ctx = { ...resolveCtx(parseArgs([]), {}, { profiles: {} }) };
  function site(csp: string) {
    const calls: { method: string; url: string; headers: Record<string, string> }[] = [];
    const html = page(
      `${snippet()}<script src="/app.js"></script><script src="https://other.example/x.js"></script>`,
    );
    const f = async (url: string, init?: { method?: string; headers?: Record<string, string> }) => {
      const method = init?.method ?? "GET";
      calls.push({ method, url, headers: init?.headers ?? {} });
      const res = (status: number, text: string, headers: Record<string, string> = {}) => ({
        ok: status < 300,
        status,
        url,
        headers: { get: (k: string) => headers[k] ?? null },
        text: async () => text,
        json: async () => JSON.parse(text) as unknown,
      });
      if (method === "OPTIONS")
        return res(204, "", { "access-control-allow-origin": init?.headers?.origin ?? "" });
      if (url === PAGE) return res(200, html, { "content-security-policy": csp });
      if (url === "https://shop.example/app.js") return res(200, "console.log(1)");
      if (url === `${CDN}@0.4.0/dist/manifest.json`) return res(200, JSON.stringify(MANIFEST));
      return res(404, "");
    };
    return { f: f as unknown as typeof fetch, calls };
  }

  it("fetches the page, its same-origin scripts, the manifest and a preflight", async () => {
    const { f, calls } = site(
      `script-src 'self' https://cdn.example 'unsafe-inline'; connect-src 'self'`,
    );
    const checks = await checkPage(PAGE, ctx, f);
    const by = Object.fromEntries(checks.map((c) => [c.check, c]));
    expect(by.page?.status).toBe("pass");
    expect(by["csp connect"]).toMatchObject({ status: "fail" });
    expect(by["csp connect"]?.detail).toContain(EDGE);
    expect(by["csp script"]?.status).toBe("pass");
    expect(by.sri?.status).toBe("pass");
    expect(by.preflight?.status).toBe("pass");
    expect(by["secret leak"]?.detail).toContain("1 same-origin script(s)");
    // the other origin's script is not fetched
    expect(calls.map((c) => c.url)).not.toContain("https://other.example/x.js");
    const options = calls.find((c) => c.method === "OPTIONS");
    expect(options?.url).toBe(`${EDGE}/v1/batch?k=bvp_public123`);
    expect(options?.headers).toMatchObject({
      origin: "https://shop.example",
      "access-control-request-method": "POST",
    });
    // the same page with the edge allowed has no failure
    const ok = await checkPage(
      PAGE,
      ctx,
      site(`script-src 'self' https://cdn.example 'unsafe-inline'; connect-src 'self' ${EDGE}`).f,
    );
    expect(ok.filter((c) => c.status === "fail")).toEqual([]);
  });

  it("reports a page that does not load", async () => {
    const f = (async () => {
      throw new Error("getaddrinfo ENOTFOUND shop.example");
    }) as unknown as typeof fetch;
    expect(await checkPage(PAGE, ctx, f)).toMatchObject([{ check: "page", status: "fail" }]);
    const gone = site("").f;
    expect(await checkPage("https://shop.example/missing", ctx, gone)).toMatchObject([
      { check: "page", status: "fail", detail: "https://shop.example/missing: status 404" },
    ]);
  });
});
