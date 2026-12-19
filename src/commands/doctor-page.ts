import { createHash } from "node:crypto";
import type { Ctx } from "../ctx.ts";
import { client, type Fetch } from "../http.ts";
import type { Check, Status } from "./doctor.ts";

// `bivrotha doctor --url <page>` (DX-58): the failures that only show on a deployed page. A
// Content-Security-Policy that blocks the edge or the SDK script, a stale SRI hash, an origin the
// edge refuses, a secret key in the HTML or a bundle. pageChecks is pure; checkPage fetches.

export const MAX_PAGE_BYTES = 5 * 1024 * 1024;
export const MAX_SCRIPTS = 30;
export const MAX_SCAN_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 10_000;

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Response headers by lower-case name. */
export type PageHeaders = Record<string, string | null | undefined>;
export interface Policy {
  directives: Map<string, string[]>;
  /** From Content-Security-Policy-Report-Only: a violation is reported, never blocked. */
  reportOnly: boolean;
}
export interface PageScript {
  url: string;
  text: string;
}
/** `dist/manifest.json` of an SDK version: per file, its SRI hash. */
export interface Manifest {
  version?: string;
  files?: Record<string, { integrity?: string }>;
}
export type Preflight =
  | { url: string; status: number; allowOrigin: string | null }
  | { url: string; error: string };
export interface PageCtx {
  /** The page's final URL (after redirects). */
  url: string;
  edgeUrl: string;
  /** Answer to OPTIONS <edge>/v1/batch from the page's origin; absent when no public key is known. */
  preflight?: Preflight | undefined;
}

/** One policy's directives. A repeated directive keeps its first value, as browsers do. */
export function parseCsp(policy: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), sources);
  }
  return out;
}

const ENTITY: Record<string, string> = {
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
  "&apos;": "'",
  "&lt;": "<",
  "&gt;": ">",
};
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    const v = m[2] ?? m[3] ?? m[4] ?? "";
    out[(m[1] ?? "").toLowerCase()] = v.replace(/&(?:amp|quot|#39|#x27|apos|lt|gt);/gi, (e) => {
      return ENTITY[e.toLowerCase()] ?? e;
    });
  }
  return out;
}
interface ScriptTag {
  attrs: Record<string, string>;
  body: string;
}
const scriptTags = (html: string): ScriptTag[] =>
  [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].map((m) => ({
    attrs: attrs(m[1] ?? ""),
    body: m[2] ?? "",
  }));

/** Every policy on the page: both headers (a header may hold several, comma-separated) and meta tags. */
export function pagePolicies(html: string, headers: PageHeaders): Policy[] {
  const out: Policy[] = [];
  const add = (v: string | null | undefined, reportOnly: boolean) => {
    for (const p of (v ?? "").split(","))
      if (p.trim()) out.push({ directives: parseCsp(p), reportOnly });
  };
  add(headers["content-security-policy"], false);
  add(headers["content-security-policy-report-only"], true);
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    if (a["http-equiv"]?.toLowerCase() === "content-security-policy") add(a.content, false);
  }
  return out;
}

const DEFAULT_PORT: Record<string, string> = {
  "http:": "80",
  "https:": "443",
  "ws:": "80",
  "wss:": "443",
};

/** Whether one CSP source expression allows `target` on a page served from `self`. */
export function sourceAllows(src: string, target: URL, self: URL): boolean {
  const s = src.toLowerCase();
  if (s === "*") return /^(https?|wss?):$/.test(target.protocol);
  if (s === "'self'")
    return (
      target.origin === self.origin || (target.host === self.host && target.protocol === "https:")
    );
  if (s.startsWith("'")) return false;
  if (/^[a-z][a-z0-9+.-]*:$/.test(s))
    return target.protocol === s || (s === "http:" && target.protocol === "https:");
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*|(?:\*\.)?[^/:*]+)(?::(\d+|\*))?(\/.*)?$/i.exec(src);
  if (!m) return false;
  const scheme = m[1]?.toLowerCase();
  const host = (m[2] ?? "").toLowerCase();
  const proto = target.protocol.slice(0, -1);
  // a source without a scheme takes the page's, and an http source also covers https
  if (scheme) {
    if (scheme !== proto && !(scheme === "http" && proto === "https")) return false;
  } else if (target.protocol !== self.protocol && proto !== "https") return false;
  const name = target.hostname.toLowerCase();
  if (host !== "*" && (host.startsWith("*.") ? !name.endsWith(host.slice(1)) : name !== host))
    return false;
  const standard = DEFAULT_PORT[target.protocol] ?? "";
  const port = target.port || standard;
  if (m[3] ? m[3] !== "*" && m[3] !== port : port !== standard) return false;
  const path = m[4];
  if (path && path !== "/")
    return path.endsWith("/") ? target.pathname.startsWith(path) : target.pathname === path;
  return true;
}

export interface SdkRef {
  /** URL up to the package name, e.g. https://cdn.example/npm/@bivrotha/sdk */
  base: string;
  version: string;
  file: string;
  url: string;
  integrity?: string | undefined;
  /** Loaded by an inline script (the loader snippet or a module import), not a script tag. */
  inline: boolean;
  tag: ScriptTag;
}
const SDK_URL = /(https?:\/\/[^"'\s<>]+?\/@bivrotha\/sdk)@([^/"'\s]+)\/dist\/([\w.-]+\.js)/;
const LOADER_SRC = /s\.src="([^"]+\/@bivrotha\/sdk)"\+"@"\+v\+"\/dist\/(bivrotha\.global\.js)"/;
const LOADER_PIN = /(?:L\(|F=\[)"([^"]+)","([^"]*)"/;

/** The SDK the page loads: a script tag, the loader snippet, or a module import in an inline script. */
export function findSdk(html: string): SdkRef | undefined {
  for (const tag of scriptTags(html)) {
    const src = tag.attrs.src;
    const m = src ? SDK_URL.exec(src) : null;
    if (m)
      return {
        base: m[1] ?? "",
        version: m[2] ?? "",
        file: m[3] ?? "",
        url: m[0],
        integrity: tag.attrs.integrity || undefined,
        inline: false,
        tag,
      };
    if (src) continue;
    const l = LOADER_SRC.exec(tag.body);
    const pin = LOADER_PIN.exec(tag.body);
    if (l && pin)
      return {
        base: l[1] ?? "",
        version: pin[1] ?? "",
        file: l[2] ?? "",
        url: `${l[1]}@${pin[1]}/dist/${l[2]}`,
        integrity: pin[2] || undefined,
        inline: true,
        tag,
      };
    const im = SDK_URL.exec(tag.body);
    if (im)
      return {
        base: im[1] ?? "",
        version: im[2] ?? "",
        file: im[3] ?? "",
        url: im[0],
        integrity: undefined,
        inline: true,
        tag,
      };
  }
  return undefined;
}

/** Origin the page's SDK talks to when the HTML says so: a `proxy`, an `endpoint` or a data-endpoint attribute. */
export function findEndpoint(html: string, pageUrl: string): string | undefined {
  const value = (name: string) =>
    new RegExp(`["']?\\b${name}["']?\\s*:\\s*["']((?:https?:)?/[^"']*)["']`).exec(html)?.[1];
  const found =
    value("proxy") ??
    value("endpoint") ??
    /data-(?:bv-)?endpoint\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];
  try {
    return found ? new URL(found, pageUrl).origin : undefined;
  } catch {
    return undefined;
  }
}

/** The public key on the page (bvp_...), which a preflight must carry in ?k=. */
export const findPublicKey = (html: string): string | undefined =>
  /bvp_[A-Za-z0-9_-]{6,}/.exec(html)?.[0];

const b64 = (hex: string) =>
  btoa(hex.replace(/../g, (h) => String.fromCharCode(Number.parseInt(h, 16))));
/** The CSP hash sources that allow this inline script. */
export const inlineHashes = (body: string): string[] =>
  ["sha256", "sha384", "sha512"].map(
    (alg) => `'${alg}-${b64(createHash(alg).update(body).digest("hex"))}'`,
  );

const directive = (p: Policy, ...names: string[]) => {
  for (const name of names) {
    const sources = p.directives.get(name);
    if (sources) return { name, sources };
  }
  return undefined;
};

/** Why a policy blocks the SDK script, or "" when it allows it. */
function scriptBlock(p: Policy, sdk: SdkRef, self: URL): string {
  const d = directive(p, "script-src-elem", "script-src", "default-src");
  if (!d) return "";
  const lower = d.sources.map((s) => s.toLowerCase());
  const target = new URL(sdk.url);
  const hostOk = d.sources.some((s) => sourceAllows(s, target, self));
  const nonce = sdk.tag.attrs.nonce;
  const nonceOk = !!nonce && d.sources.includes(`'nonce-${nonce}'`);
  if (!sdk.inline)
    return hostOk || nonceOk ? "" : `${d.name} does not allow ${target.origin}: add it`;
  const hashes = inlineHashes(sdk.tag.body);
  // a nonce or a hash in the policy switches 'unsafe-inline' off
  const strict = lower.some((s) => /^'(nonce|sha(256|384|512))-/.test(s));
  const inlineOk =
    nonceOk ||
    hashes.some((h) => d.sources.includes(h)) ||
    (!strict && lower.includes("'unsafe-inline'"));
  if (!inlineOk)
    return `${d.name} does not allow the inline snippet: add ${hashes[0]} or put a nonce on its <script>`;
  // the snippet injects the SDK script: its host must be allowed too, unless trust propagates
  return hostOk || lower.includes("'strict-dynamic'")
    ? ""
    : `${d.name} does not allow ${target.origin}, which the snippet loads the SDK from: add it`;
}

/**
 * The page checks, from what was fetched. `manifest` is the SDK version's manifest, a string when
 * it could not be read, undefined when the page loads no SDK script.
 */
export function pageChecks(
  html: string,
  headers: PageHeaders,
  scripts: PageScript[],
  manifest: Manifest | string | undefined,
  ctx: PageCtx,
): Check[] {
  const out: Check[] = [];
  const add = (check: string, status: Status, detail: string) =>
    out.push({ check, status, detail });
  const self = new URL(ctx.url);
  const policies = pagePolicies(html, headers);
  // a report-only policy never blocks: its violations are warnings
  const verdict = (blocking: Policy[]): Status =>
    blocking.some((p) => !p.reportOnly) ? "fail" : "warn";
  const note = (blocking: Policy[]) =>
    blocking.some((p) => !p.reportOnly) ? "" : " (report-only policy)";

  // csp connect: what the page calls is the endpoint it names, else the configured edge
  const endpoint = findEndpoint(html, ctx.url) ?? new URL(ctx.edgeUrl).origin;
  const batch = new URL(`${endpoint}/v1/batch`);
  if (!policies.length) add("csp connect", "pass", "the page sends no Content-Security-Policy");
  else {
    const blocking = policies.filter((p) => {
      const d = directive(p, "connect-src", "default-src");
      return d && !d.sources.some((s) => sourceAllows(s, batch, self));
    });
    const d = blocking[0] ? directive(blocking[0], "connect-src", "default-src") : undefined;
    if (!d) add("csp connect", "pass", `connect-src allows ${endpoint}`);
    else
      add(
        "csp connect",
        verdict(blocking),
        `${d.name} (${d.sources.join(" ")}) does not allow ${endpoint}${note(blocking)}: add it to connect-src`,
      );
  }

  // csp script
  const sdk = findSdk(html);
  if (!sdk)
    add(
      "csp script",
      "skip",
      "no SDK script tag or loader snippet in the HTML (a bundled SDK needs connect-src only)",
    );
  else if (!policies.length) add("csp script", "pass", "the page sends no Content-Security-Policy");
  else {
    const blocking = policies.filter((p) => scriptBlock(p, sdk, self));
    const why = blocking[0] ? scriptBlock(blocking[0], sdk, self) : "";
    if (!why) add("csp script", "pass", `script-src allows ${new URL(sdk.url).origin}`);
    else add("csp script", verdict(blocking), `${why}${note(blocking)}`);
  }

  // sdk version and sri
  if (!sdk) {
    add("sdk version", "skip", "no SDK script on the page");
    add("sri", "skip", "no SDK script on the page");
  } else {
    const exact = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(sdk.version);
    const range = exact
      ? ""
      : ": that is a range, pin an exact version (a range changes under you and breaks SRI)";
    if (manifest === undefined || typeof manifest === "string") {
      add(
        "sdk version",
        "warn",
        `${sdk.version}${range}; manifest not read (${manifest ?? "not fetched"})`,
      );
      add(
        "sri",
        sdk.integrity ? "skip" : "warn",
        sdk.integrity
          ? "needs the manifest"
          : "the SDK script has no integrity attribute: add the manifest's sha384 hash",
      );
    } else {
      if (!exact) add("sdk version", "warn", `${sdk.version} (now ${manifest.version})${range}`);
      else if (manifest.version && manifest.version !== sdk.version)
        add(
          "sdk version",
          "fail",
          `the page loads ${sdk.version} but the manifest at that URL says ${manifest.version}`,
        );
      else add("sdk version", "pass", `${sdk.version}, matches its manifest`);
      const want = manifest.files?.[sdk.file]?.integrity;
      if (!sdk.integrity)
        add(
          "sri",
          "warn",
          `the SDK script has no integrity attribute${want ? `: the manifest's hash for ${sdk.file} is ${want}` : ""}`,
        );
      else if (!want)
        add("sri", "warn", `the manifest of ${sdk.version} has no entry for ${sdk.file}`);
      else if (sdk.integrity.split(/\s+/).includes(want))
        add("sri", "pass", `integrity matches the manifest of ${sdk.version}`);
      else
        add(
          "sri",
          "fail",
          `stale hash: the page has ${sdk.integrity}, the manifest of ${sdk.version} has ${want}: regenerate the snippet`,
        );
    }
  }

  // preflight
  const pf = ctx.preflight;
  if (!pf)
    add(
      "preflight",
      "skip",
      "no public key (bvp_...) on the page: pass --property with a token so it can be looked up",
    );
  else if ("error" in pf) add("preflight", "fail", `OPTIONS ${pf.url}: ${pf.error}`);
  else if (pf.allowOrigin === self.origin || pf.allowOrigin === "*")
    add("preflight", "pass", `${endpoint} accepts requests from ${self.origin}`);
  else
    add(
      "preflight",
      "fail",
      `${endpoint} refused a preflight from ${self.origin} (status ${pf.status}): add the origin to the property's allowed origins`,
    );

  // secret leak: the place is printed, the key never
  const hits: string[] = [];
  for (const f of [{ url: ctx.url, text: html }, ...scripts])
    for (const m of f.text.matchAll(/bvk_[A-Za-z0-9]{8,}/g))
      hits.push(`${f.url} at offset ${m.index ?? 0}`);
  if (hits.length)
    add(
      "secret leak",
      "fail",
      `a bvk_ secret key is in ${hits.slice(0, 5).join("; ")}${hits.length > 5 ? ` and ${hits.length - 5} more place(s)` : ""}: rotate it now and use the bvp_ public key in browsers`,
    );
  else
    add(
      "secret leak",
      "pass",
      `no bvk_ secret in the HTML or ${scripts.length} same-origin script(s)`,
    );
  return out;
}

type Res = Awaited<ReturnType<Fetch>>;
interface Reader {
  read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
  cancel(): Promise<void>;
}

/** The body as text, read no further than `max` bytes. */
async function readCapped(r: Res, max: number): Promise<string> {
  const body = r.body as { getReader?(): Reader } | null | undefined;
  if (!body?.getReader) return (await r.text()).slice(0, max);
  const reader = body.getReader();
  const dec = new TextDecoder();
  let out = "";
  for (let n = 0; ; ) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    n += value.length;
    out += dec.decode(value, { stream: true });
    if (n >= max) {
      await reader.cancel();
      break;
    }
  }
  return out + dec.decode();
}

const get = (f: Fetch, url: string, accept: string) =>
  f(url, {
    method: "GET",
    headers: { "user-agent": "bivrotha-cli", accept },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

/** Fetch one page and what its checks need (same-origin scripts, the SDK manifest, a preflight), then check it. */
export async function checkPage(pageUrl: string, ctx: Ctx, f: Fetch): Promise<Check[]> {
  let r: Res;
  let html: string;
  try {
    r = await get(f, pageUrl, "text/html,*/*");
    if (!r.ok) return [{ check: "page", status: "fail", detail: `${pageUrl}: status ${r.status}` }];
    html = await readCapped(r, MAX_PAGE_BYTES);
  } catch (e) {
    return [{ check: "page", status: "fail", detail: `${pageUrl}: ${msg(e)}` }];
  }
  // redirects are followed: policies and origins are those of the page that answered
  const url = (r as { url?: string }).url || pageUrl;
  const self = new URL(url);
  const headers: PageHeaders = {
    "content-security-policy": r.headers.get("content-security-policy"),
    "content-security-policy-report-only": r.headers.get("content-security-policy-report-only"),
  };

  const srcs = new Set<string>();
  for (const t of scriptTags(html)) {
    if (!t.attrs.src) continue;
    try {
      const u = new URL(t.attrs.src, url);
      if (u.origin === self.origin) srcs.add(u.href);
    } catch {
      // not a URL: nothing to scan
    }
  }
  const scripts: PageScript[] = [];
  let budget = MAX_SCAN_BYTES - html.length;
  for (const src of [...srcs].slice(0, MAX_SCRIPTS)) {
    if (budget <= 0) break;
    try {
      const s = await get(f, src, "*/*");
      if (!s.ok) continue;
      const text = await readCapped(s, budget);
      budget -= text.length;
      scripts.push({ url: src, text });
    } catch {
      // a script that does not load cannot leak a key to visitors either
    }
  }

  const sdk = findSdk(html);
  let manifest: Manifest | string | undefined;
  if (sdk) {
    const at = `${sdk.base}@${sdk.version}/dist/manifest.json`;
    try {
      const m = await get(f, at, "application/json");
      manifest = m.ok ? ((await m.json()) as Manifest) : `${at}: status ${m.status}`;
    } catch (e) {
      manifest = `${at}: ${msg(e)}`;
    }
  }

  // a preflight carries no custom header, so the edge needs the public key in ?k=
  let key = findPublicKey(html);
  if (!key && ctx.token && ctx.property)
    try {
      const p = (await client(ctx, f).mgmt(
        "GET",
        `properties/${encodeURIComponent(ctx.property)}`,
      )) as { publicKey?: string } | null;
      key = p?.publicKey || undefined;
    } catch {
      // the account checks report a bad token or property
    }
  let preflight: Preflight | undefined;
  if (key) {
    const target = `${findEndpoint(html, url) ?? ctx.edgeUrl}/v1/batch`;
    try {
      const o = await f(`${target}?k=${encodeURIComponent(key)}`, {
        method: "OPTIONS",
        headers: {
          origin: self.origin,
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      preflight = {
        url: target,
        status: o.status,
        allowOrigin: o.headers.get("access-control-allow-origin"),
      };
    } catch (e) {
      preflight = { url: target, error: msg(e) };
    }
  }

  return [
    { check: "page", status: "pass", detail: `${url} (${html.length} bytes)` },
    ...pageChecks(html, headers, scripts, manifest, { url, edgeUrl: ctx.edgeUrl, preflight }),
  ];
}
