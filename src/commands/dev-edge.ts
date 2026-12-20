import { createHash } from "node:crypto";
import type { Receipt } from "./dev.ts";

// The routes of `bivrotha dev` (DX-59): every edge route the SDKs call, answered from a fixtures
// file and the state of this session. Pure: no sockets and no files, so tests call handle().

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strs = (v: unknown): string[] => arr(v).filter((x): x is string => typeof x === "string");
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null)) as T;

export const FIXTURE_KEYS = [
  "sdkConfig",
  "flags",
  "profiles",
  "recommendations",
  "lookalike",
  "consent",
  "groups",
  "messages",
] as const;
/** The fixtures file (`--fixtures dev.yaml`): one map per key, see the README. */
export type Fixtures = Partial<Record<(typeof FIXTURE_KEYS)[number], Obj>>;

/** A parsed fixtures document, or an error naming the file and the key that is wrong. */
export function checkFixtures(v: unknown, file: string): Fixtures {
  if (v === null || v === undefined) return {};
  if (!isObj(v)) throw new Error(`${file}: fixtures must be a map`);
  const out: Fixtures = {};
  for (const [k, x] of Object.entries(v)) {
    const key = FIXTURE_KEYS.find((f) => f === k);
    if (!key) throw new Error(`${file}: unknown key "${k}" (allowed: ${FIXTURE_KEYS.join(", ")})`);
    if (x === null || x === undefined) continue;
    if (!isObj(x)) throw new Error(`${file}: ${k} must be a map`);
    out[key] = x;
  }
  return out;
}

const ALIAS: Record<string, string> = {
  personalisation: "personalization",
  personalize: "personalization",
  necessary: "security",
  ads: "advertising",
  marketing: "advertising",
  recommendation: "recommendations",
  cleanroom: "clean_room",
  ai: "ai_assist", // MK-91
  ai_training: "ai_improvement",
};
export const PURPOSES = [
  "personalization",
  "analytics",
  "advertising",
  "recommendations",
  "measurement",
  "research",
  "security",
  "clean_room",
  "messaging",
  "ai_assist",
  "ai_improvement",
];
/** The short purpose name of any accepted spelling (PURPOSE_ANALYTICS, analytics, ads, ...). */
export function purposeName(p: unknown): string {
  const s = String(p)
    .replace(/^purpose_/i, "")
    .toLowerCase()
    .replaceAll("-", "_");
  return ALIAS[s] ?? s;
}

/** `*` globs, as the edge's `keys` filter. */
export const globMatch = (pattern: string, s: string): boolean =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  ).test(s);

interface Pick {
  variant: string;
  value?: unknown;
}
function pick(x: unknown): Pick {
  const o = isObj(x) ? x : { variant: x };
  const scalar = o.value !== undefined && typeof o.value !== "object" ? o.value : "on";
  return {
    variant: String(o.variant ?? scalar),
    ...(o.value === undefined ? {} : { value: o.value }),
  };
}

/**
 * One flag of the ruleset `GET /v1/flags` serves, from a fixture entry: `{variant, value}` (every
 * visitor gets it), `{bySubject: {<subject>: {...}}, default: {...}}`, or a full ruleset flag
 * (anything with `variants` or `default_variant`), which is passed through.
 */
export function fixtureFlag(key: string, v: unknown): Obj {
  const f = obj(v);
  if (Array.isArray(f.variants) || f.default_variant !== undefined)
    return { enabled: true, ...f, key };
  const by = Object.entries(obj(f.bySubject)).map(([s, x]) => [s, pick(x)] as const);
  const def = pick(f.bySubject === undefined ? v : (f.default ?? { variant: "control" }));
  const variants = new Map<string, Obj>();
  for (const p of [def, ...by.map(([, x]) => x)])
    if (!variants.has(p.variant))
      variants.set(p.variant, {
        key: p.variant,
        // the default takes every visitor no rule names
        weight: variants.size === 0 ? 100 : 0,
        ...(p.value === undefined ? {} : { value: p.value }),
      });
  const sample = def.value;
  const type =
    sample === undefined
      ? undefined
      : typeof sample === "boolean" || typeof sample === "number" || typeof sample === "string"
        ? typeof sample
        : "json";
  return {
    key,
    enabled: true,
    default_variant: def.variant,
    variants: [...variants.values()],
    rollout_pct: 100,
    ...(type ? { type } : {}),
    ...(by.length
      ? {
          rules: by.map(([s, x]) => ({
            id: `subject:${s}`,
            conditions: [{ attr: "subject", op: "eq", value: s }],
            variant: x.variant,
          })),
        }
      : {}),
  };
}

/** Defaults read from the config file (bivrotha.yaml), under the fixtures. */
export interface DevConfig {
  /** Flags in the ruleset form the edge serves (`key`, not `name`). */
  flags: Obj[];
  sdkConfig?: Obj | undefined;
}

/** The `flags` and `sdkConfig` blocks of a config document as the edge would serve them. */
export function configDefaults(raw: Obj): DevConfig {
  const flags: Obj[] = [];
  for (const it of arr(raw.flags)) {
    const { name, property: _p, propertyId: _i, guardrails: _g, ...rest } = obj(it);
    const key = String(rest.key ?? name ?? "");
    // one dev edge serves one property: the first flag of a key wins
    if (key && !flags.some((f) => f.key === key)) flags.push({ ...rest, key });
  }
  const first = arr(raw.sdkConfig).find(isObj);
  const { property: _p, propertyId: _i, ...sdkConfig } = obj(first);
  return { flags, ...(first ? { sdkConfig } : {}) };
}

export interface DevOptions {
  fixtures: Fixtures;
  config: DevConfig;
  /** Envelope and schema check of one event (checkEvent with the loaded schemas). */
  check(ev: Obj): Receipt;
  /** Every envelope received, dry runs excluded (`--record`). */
  record?: ((ev: Obj) => void) | undefined;
  log?: ((r: Receipt, ev: Obj) => void) | undefined;
  now?: (() => number) | undefined;
  version?: string | undefined;
  /** Extra fields of `GET /healthz`. */
  info?: (() => Obj) | undefined;
}

export interface DevRequest {
  method: string;
  /** Path and query. */
  url: string;
  headers?: Record<string, string | string[] | undefined> | undefined;
  body?: string | undefined;
}
/** An open event stream: `poll` returns what to write next and moves the cursor. */
export interface Sse {
  kind: "flags" | "changes";
  cursor: string;
  subject?: string | undefined;
}
export interface DevResponse {
  status: number;
  headers: Record<string, string>;
  body: string | Uint8Array;
  sse?: Sse;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers":
    "content-type, content-encoding, x-bivrotha-property, x-bivrotha-secret, x-bivrotha-key, " +
    "x-bivrotha-visitor, x-bivrotha-test, x-request-id, idempotency-key, if-none-match, authorization",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-max-age": "600",
  // a page on a public origin may call this loopback address
  "access-control-allow-private-network": "true",
  "access-control-expose-headers": "x-request-id, etag, retry-after, bivrotha-test",
};

// 1x1 transparent GIF, as GET /v1/pixel answers.
const GIF = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"), (c) =>
  c.charCodeAt(0),
);

interface Consent {
  purposes: string[];
  denied: string[];
  receipts: Obj[];
}
interface Pref {
  value: unknown;
  source: string;
  updatedAt: string;
}
interface Group {
  kind?: string;
  traits: Obj;
  members: string[];
  updatedAt: string;
}
interface Call {
  m: string;
  q: URLSearchParams;
  /** Path parameters, decoded. */
  p: string[];
  body: Obj;
  rid: string;
}
interface Out {
  status?: number;
  body?: unknown;
  /** Answer 304 to a matching If-None-Match. */
  etag?: boolean;
  raw?: Uint8Array;
  sse?: Sse;
}
type Handler = (c: Call) => Out;

const fail = (status: number, code: string, message: string): Out => ({
  status,
  body: { error: { code, message } },
});
const subjectOf = (v: unknown): string | undefined => {
  if (typeof v === "string") return v || undefined;
  const o = obj(v);
  for (const k of ["accountId", "anonymousId", "propertyIdScoped"])
    if (typeof o[k] === "string" && o[k]) return o[k] as string;
  return undefined;
};
const subjectKeys = (ev: Obj): string[] => {
  const s = obj(ev.subject);
  return [s.propertyIdScoped, s.anonymousId, s.accountId].filter(
    (x): x is string => typeof x === "string" && x !== "",
  );
};

export function createDevEdge(o: DevOptions) {
  const now = () => new Date((o.now ?? Date.now)()).toISOString();
  const traits = new Map<string, Obj>();
  const consent = new Map<string, Consent>();
  const prefs = new Map<string, Record<string, Pref>>();
  const prefLog: Obj[] = [];
  const groups = new Map<string, Group | null>();
  const fates = new Map<string, { receipt: Receipt; event: Obj }>();
  const seen = new Map<string, number>();
  const erased = new Set<string>();
  const read = new Set<string>();
  const changes: Obj[] = [];
  let requests = 0;
  let consentChanges = 0;
  const wearers = new Map<string, Obj>();

  const fxProfile = (s: string): Obj | undefined => {
    const p = o.fixtures.profiles?.[s];
    return isObj(p) && !erased.has(s) ? p : undefined;
  };
  const consentOf = (keys: string[]): Consent | undefined => {
    for (const k of keys) {
      const c = consent.get(k);
      if (c) return c;
      const f = o.fixtures.consent?.[k];
      if (isObj(f))
        return {
          purposes: strs(f.purposes).map(purposeName),
          denied: strs(f.denied).map(purposeName),
          receipts: [],
        };
    }
    return undefined;
  };
  /** Whether stored consent lets `purpose` through; no stored consent allows (claim only). */
  const granted = (keys: string[], ...purposes: string[]): boolean => {
    const c = consentOf(keys);
    return !c || purposes.some((p) => p === "security" || c.purposes.includes(p));
  };
  const prefsOf = (s: string): Record<string, Pref> => {
    const mine = prefs.get(s);
    if (mine) return mine;
    const out: Record<string, Pref> = {};
    for (const [k, value] of Object.entries(obj(fxProfile(s)?.preferences)))
      out[k] = { value, source: "stated", updatedAt: now() };
    return out;
  };
  const groupOf = (id: string): Group | undefined => {
    if (groups.has(id)) return groups.get(id) ?? undefined;
    const f = o.fixtures.groups?.[id];
    if (!isObj(f)) return undefined;
    return {
      ...(typeof f.kind === "string" ? { kind: f.kind } : {}),
      traits: obj(f.traits),
      members: arr(f.members)
        .map(subjectOf)
        .filter((x): x is string => !!x),
      updatedAt: now(),
    };
  };
  const groupIds = (): string[] =>
    [...new Set([...Object.keys(o.fixtures.groups ?? {}), ...groups.keys()])]
      .filter((id) => groupOf(id))
      .sort();
  const change = (subject: string, kind: string, detail: Obj) =>
    changes.push({ id: changes.length + 1, subject, kind, detail, at: now() });

  function flagsDoc(subject?: string): Obj {
    const flags = new Map<string, Obj>();
    for (const f of o.config.flags) flags.set(String(f.key), f);
    for (const [k, v] of Object.entries(o.fixtures.flags ?? {})) flags.set(k, fixtureFlag(k, v));
    const predicted: Obj = {};
    if (subject)
      for (const [k, v] of Object.entries(obj(fxProfile(subject)?.predictions)))
        predicted[`predicted.${k}`] = isObj(v) ? v.score : v;
    return {
      ...(subject ? { subject, traits: predicted } : {}),
      environment: "dev",
      flags: [...flags.values()],
    };
  }
  const etagOf = (body: unknown) =>
    `"${createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 16)}"`;

  function profileDoc(subject: string, purpose: string | null): Obj {
    const fx = fxProfile(subject);
    const session = traits.get(subject);
    if (!fx && !session && !seen.get(subject) && !prefs.get(subject))
      return { subject, known: false };
    const p = purposeName(purpose || "personalization");
    const allowed = granted([subject], p);
    const c = consentOf([subject]);
    const base = {
      subject,
      known: true,
      profileId: `dev-${subject}`,
      purpose: p,
      access: { allowed, reason: allowed ? null : "no_consent", network: false },
      asOf: now(),
    };
    if (!allowed) return base;
    const { traits: t, features: _f, audiences, preferences: _p, ...rest } = fx ?? {};
    return {
      ...base,
      ...rest,
      traits: { ...obj(t), ...session },
      preferences: Object.fromEntries(
        Object.entries(prefsOf(subject)).map(([k, v]) => [k, v.value]),
      ),
      segments: arr(audiences).map((a) =>
        isObj(a) ? a : { id: String(a), name: String(a), source: "fixture" },
      ),
      consent: { purposes: c?.purposes ?? [], withdrawn: !!c && c.purposes.length === 0 },
    };
  }
  const audiencesOf = (s: string): string[] =>
    arr(fxProfile(s)?.audiences).map((a) => (isObj(a) ? String(a.id) : String(a)));
  const prefDoc = (s: string): Obj => ({ subject: s, preferences: prefsOf(s) });

  /** Stored consent wins over a claim, as the edge's consent lane: nothing granted is left -> anonymous. */
  function lane(ev: Obj, r: Receipt): Receipt {
    if (r.status === "rejected") return r;
    const c = consentOf(subjectKeys(ev));
    if (!c) return r;
    const claimed = arr(ev.purposes).map(purposeName);
    const kept = claimed.length
      ? claimed.filter((p) => p === "security" || c.purposes.includes(p))
      : c.purposes;
    return kept.length ? r : { eventId: r.eventId, status: "anonymous", reason: "declined" };
  }

  function ingest(kind: string, list: Obj[], dry: boolean): Receipt[] {
    return list.map((raw) => {
      const ev = kind ? { ...raw, eventName: kind } : raw;
      let r: Receipt = kind
        ? { eventId: String(ev.eventId ?? ""), status: "accepted" }
        : o.check(ev);
      const attrs = obj(ev.attributes ?? ev.traits);
      const groupId = typeof attrs.group_id === "string" ? attrs.group_id : "";
      if (kind === "group" && !groupId)
        r = {
          eventId: r.eventId,
          status: "rejected",
          reason: "invalid_envelope",
          errors: ["attributes.group_id: required"],
        };
      r = lane(ev, r);
      if (dry) return r;
      o.record?.(ev);
      const keys = subjectKeys(ev);
      if (r.status === "accepted") {
        for (const k of keys) seen.set(k, (seen.get(k) ?? 0) + 1);
        if (kind === "identify" || kind === "traits")
          for (const k of keys) traits.set(k, { ...traits.get(k), ...attrs });
        if (kind === "group") {
          const g = groupOf(groupId) ?? { traits: {}, members: [], updatedAt: now() };
          const { group_id: _g, ...rest } = attrs;
          groups.set(groupId, {
            ...g,
            traits: { ...g.traits, ...rest },
            members: [...new Set([...g.members, ...keys.slice(0, 1)])],
            updatedAt: now(),
          });
        }
      }
      if (r.eventId)
        fates.set(r.eventId, {
          receipt: r,
          event: {
            id: r.eventId,
            eventName: String(ev.eventName ?? ""),
            status:
              r.status === "accepted" ? "stored" : r.status === "rejected" ? "failed" : r.status,
            ...(r.reason ? { reason: r.reason } : {}),
            ...(r.errors ? { detail: r.errors } : {}),
            receivedAt: now(),
            ...(typeof ev.occurredAt === "string" ? { occurredAt: ev.occurredAt } : {}),
            ...(keys[0] ? { subject: keys[0] } : {}),
          },
        });
      o.log?.(r, kind ? { eventName: kind, attributes: attrs } : ev);
      return r;
    });
  }
  const accept = (kind: string): Handler => {
    return ({ body, q }) => {
      const list = (Array.isArray(body.events) ? body.events : [body]).map(obj);
      const dry = ["1", "true"].includes(q.get("dryRun") ?? "");
      const receipts = ingest(kind, list, dry);
      if (dry) return { body: { dryRun: true, receipts } };
      const rejected = receipts.filter((r) => r.status === "rejected");
      if (list.length === 1 && rejected.length)
        return {
          status: 400,
          body: {
            error: {
              code: "invalid_envelope",
              message: rejected[0]?.errors?.join("; "),
              fields: rejected[0]?.errors,
            },
          },
        };
      return {
        status: 202,
        body: { accepted: receipts.filter((r) => r.status === "accepted").length, receipts },
      };
    };
  };

  function revoke(subject: string, purposes: string[], erase: boolean, scope?: string): Out {
    const one = erase && scope === "property"; // CS-38: this property only; the local profile stays
    if (!subject) return fail(400, "invalid_request", "subject is required");
    const cur = consentOf([subject]) ?? { purposes: [], denied: [], receipts: [] };
    const gone = purposes.length ? purposes.map(purposeName) : [...cur.purposes];
    consent.set(subject, {
      purposes: purposes.length ? cur.purposes.filter((p) => !gone.includes(p)) : [],
      denied: [...new Set([...cur.denied, ...gone])],
      receipts: cur.receipts.map((r) => ({ revokedAt: now(), ...r })),
    });
    if (erase && !one) {
      erased.add(subject);
      traits.delete(subject);
      prefs.delete(subject);
      seen.delete(subject);
    }
    return {
      status: 202,
      body: {
        status: "accepted",
        subject,
        revoked: gone,
        erase,
        ...(erase ? { scope: one ? "property" : "org" } : {}),
        effects: one
          ? [
              "subject_tombstoned_for_property",
              "property_events_deleted",
              "property_identifiers_erased",
              "property_consent_revoked",
              "profile_kept_for_other_properties",
            ]
          : ["collection_stopped", ...(erase ? ["profile_erased"] : [])],
        docs: "https://bivrotha.com/docs/consent",
        changeId: `dev-consent-${++consentChanges}`,
      },
    };
  }

  const keysOf = (q: URLSearchParams): string[] =>
    [...q.getAll("keys"), ...q.getAll("names")]
      .flatMap((s) => s.split(","))
      .map((s) => s.trim())
      .filter(Boolean);

  /** method(s), path, handler. The first match answers; the parity test walks this table. */
  const routes: [string, RegExp, Handler][] = [
    ["GET", /^\/healthz$/, () => ({ body: { ok: true, mode: "dev", ...o.info?.() } })],
    [
      "GET",
      /^\/v1\/sdk-config$/,
      // the kill switch is off unless the fixtures or the config file say otherwise
      () => ({
        body: { enabled: true, ...o.config.sdkConfig, ...o.fixtures.sdkConfig },
        etag: true,
      }),
    ],
    [
      "GET POST",
      /^\/v1\/flags$/,
      ({ q, body }) => ({
        body: flagsDoc(q.get("subject") ?? subjectOf(body.subject)),
        etag: true,
      }),
    ],
    ["GET", /^\/v1\/flags\/stream$/, () => ({ sse: { kind: "flags", cursor: "" } })],
    [
      "GET",
      /^\/v1\/profiles\/changes$/,
      ({ q }) => {
        const after = Number(q.get("after") ?? 0) || 0;
        const limit = Number(q.get("limit") ?? 100) || 100;
        const subject = q.get("subject");
        const rows = changes
          .filter((c) => Number(c.id) > after && (!subject || c.subject === subject))
          .slice(0, limit);
        return { body: { changes: rows, next: String(rows.at(-1)?.id ?? after) } };
      },
    ],
    [
      "GET",
      /^\/v1\/profiles\/changes\/stream$/,
      ({ q }) => ({
        sse: {
          kind: "changes",
          cursor: q.get("after") ?? "0",
          subject: q.get("subject") ?? undefined,
        },
      }),
    ],
    [
      "POST",
      /^\/v1\/profiles\/lookup$/,
      ({ body }) => {
        const purpose = typeof body.purpose === "string" ? body.purpose : null;
        return { body: { profiles: strs(body.subjects).map((s) => profileDoc(s, purpose)) } };
      },
    ],
    [
      "GET",
      /^\/v1\/profiles\/([^/]+)\/features$/,
      ({ p, q }) => {
        const s = p[0] ?? "";
        if (!granted([s], purposeName(q.get("purpose") || "personalization")))
          return { body: { features: [] } };
        const want = keysOf(q);
        const features = Object.entries(obj(fxProfile(s)?.features))
          .filter(([k]) => !want.length || want.some((w) => globMatch(w, k)))
          .map(([key, value]) => ({ key, value, computedAt: now(), sources: ["fixture"] }));
        return { body: { features } };
      },
    ],
    [
      "GET",
      /^\/v1\/profiles\/([^/]+)\/preferences\/history$/,
      ({ p, q }) => ({
        body: {
          subject: p[0],
          history: prefLog
            .filter((h) => h.subject === p[0])
            .reverse()
            .slice(0, Number(q.get("limit") ?? 100) || 100),
        },
      }),
    ],
    [
      "GET PUT PATCH DELETE",
      /^\/v1\/profiles\/([^/]+)\/preferences$/,
      ({ m, p, q, body }) => {
        const s = p[0] ?? "";
        if (m === "GET") return { body: prefDoc(s) };
        const cur = { ...prefsOf(s) };
        const stamp = typeof body.setAt === "string" ? Date.parse(body.setAt) : Number.NaN;
        if (body.setAt !== undefined && Number.isNaN(stamp))
          return fail(400, "invalid_request", "setAt: an RFC 3339 time is required");
        const at = Number.isNaN(stamp) ? now() : new Date(stamp).toISOString();
        const source = typeof body.source === "string" ? body.source : "stated";
        const actor = q.get("actor") ?? "dev";
        // one preference_changed per changed key, the edge's {key, before, after, source, actor, value}
        const record = (key: string, before: unknown, after: unknown, src: string) => {
          prefLog.push({ subject: s, key, value: after, source: src, actor, at });
          change(s, "preference_changed", { key, before, after, source: src, actor, value: after });
        };
        if (m === "DELETE") {
          const want = (q.get("source") || "stated").split(",");
          const all = want.includes("all");
          const bySource = { stated: 0, inferred: 0, network: 0 } as Record<string, number>;
          for (const [key, pref] of Object.entries(cur)) {
            if (!all && !want.includes(pref.source)) continue;
            bySource[pref.source] = (bySource[pref.source] ?? 0) + 1;
            delete cur[key];
            record(key, pref.value, null, pref.source);
          }
          prefs.set(s, cur);
          const cleared = Object.values(bySource).reduce((n, c) => n + c, 0);
          return { body: { subject: s, cleared, bySource } };
        }
        if (!isObj(body.values))
          return fail(400, "invalid_request", "values: an object is required");
        for (const [key, value] of Object.entries(body.values)) {
          const before = cur[key]?.value ?? null;
          // null clears one key
          if (value === null) delete cur[key];
          else cur[key] = { value, source, updatedAt: at };
          record(key, before, value, source);
        }
        prefs.set(s, cur);
        return { body: prefDoc(s) };
      },
    ],
    [
      "POST",
      /^\/v1\/profiles\/([^/]+)\/messages\/read$/,
      ({ p, body }) => {
        const mine = arr(o.fixtures.messages?.[p[0] ?? ""]).map((x) => String(obj(x).id));
        const ids = strs(body.ids).filter((id) => mine.includes(id) && !read.has(id));
        for (const id of ids) read.add(id);
        return { body: { read: ids.length } };
      },
    ],
    [
      "GET",
      /^\/v1\/profiles\/([^/]+)\/messages$/,
      ({ p, q }) => ({
        body: {
          subject: p[0],
          messages: arr(o.fixtures.messages?.[p[0] ?? ""])
            .filter((x) => !read.has(String(obj(x).id)))
            .slice(0, Number(q.get("limit") ?? 50) || 50),
        },
      }),
    ],
    [
      "GET",
      /^\/v1\/profiles\/([^/]+)$/,
      ({ p, q }) => ({ body: profileDoc(p[0] ?? "", q.get("purpose")) }),
    ],
    [
      "GET",
      /^\/v1\/segments\/([^/]+)\/membership\/([^/]+)$/,
      ({ p }) => ({ body: { member: audiencesOf(p[1] ?? "").includes(p[0] ?? "") } }),
    ],
    [
      "GET",
      /^\/v1\/audiences\/([^/:]+)\/members\/([^/]+)$/,
      ({ p }) => {
        const member = audiencesOf(p[1] ?? "").includes(p[0] ?? "");
        return { body: { subject: p[1], member, enteredAt: null, since: null } };
      },
    ],
    [
      "POST",
      /^\/v1\/audiences\/([^/:]+)\/members:check$/,
      ({ p, body }) => {
        const subjects = strs(body.subjects);
        const members = subjects
          .filter((s) => audiencesOf(s).includes(p[0] ?? ""))
          .map((subject) => ({ subject, enteredAt: null }));
        return { body: { audienceId: p[0], checked: subjects.length, members, denied: 0 } };
      },
    ],
    [
      "POST",
      /^\/v1\/recommend$/,
      ({ body }) => {
        const subject = subjectOf(body.subject) ?? subjectOf(body.subjectId);
        const all = o.fixtures.recommendations ?? {};
        const name = [body.slot, body.catalog, "default"].find(
          (k): k is string => typeof k === "string" && Array.isArray(all[k]),
        );
        const filters = obj(body.filters);
        const skip = new Set([...strs(body.seenIds), ...strs(filters.excludeIds)]);
        const limit = Number(body.limit) > 0 ? Number(body.limit) : 10;
        const list = arr(name ? all[name] : [])
          .map((x) => (isObj(x) ? x : { id: String(x) }))
          .filter((x) => !skip.has(String(x.id ?? x.itemId)))
          .slice(0, limit);
        const strategy = typeof body.strategy === "string" ? body.strategy : "for_you";
        const personal = !!subject && granted([subject], "personalization", "recommendations");
        const fallback = !list.length
          ? "empty_catalog"
          : !subject
            ? "no_subject"
            : personal
              ? undefined
              : "no_consent";
        return {
          body: {
            recId: `dev-${++requests}`,
            ...(typeof body.slot === "string" ? { slot: body.slot } : {}),
            catalog: typeof body.catalog === "string" ? body.catalog : "default",
            strategy: fallback && fallback !== "empty_catalog" ? "popular" : strategy,
            requestedStrategy: strategy,
            ...(fallback ? { fallback } : {}),
            personalized: personal && list.length > 0,
            items: list.map((x, i) => {
              const id = String(x.id ?? x.itemId);
              return {
                score: Math.round((1 - i / (list.length + 1)) * 1000) / 1000,
                reason: { code: "fixture", text: "From the dev fixtures file" },
                ...x,
                id,
                itemId: id,
              };
            }),
          },
        };
      },
    ],
    [
      "POST",
      /^\/v1\/lookalike$/,
      ({ body }) => {
        const subject = subjectOf(body.subject);
        if (subject && !granted([subject], "personalization"))
          return { body: { status: "no_consent" } };
        const answer = o.fixtures.lookalike?.query;
        return {
          body: isObj(answer)
            ? { status: "ok", scope: "site", ...answer }
            : { status: "insufficient_support", support: 0 },
        };
      },
    ],
    [
      "POST",
      /^\/v1\/lookalike\/score$/,
      ({ body }) => {
        const seed = typeof body.seed === "string" ? body.seed : "";
        if (!seed) return fail(400, "invalid_request", "seed is required");
        const subject = subjectOf(body.subject);
        if (subject && !granted([subject], "personalization"))
          return { body: { status: "no_consent" } };
        const la = o.fixtures.lookalike ?? {};
        const scores = obj(la.scores);
        let hit = scores[seed] ?? la[seed] ?? scores.default ?? la.default ?? la["*"];
        // a list holds one row per subject: [{subject, score}]
        if (Array.isArray(hit)) hit = hit.map(obj).find((x) => x.subject === subject);
        if (typeof hit === "number") hit = { score: hit };
        if (!isObj(hit) || typeof hit.score !== "number")
          return { body: { status: "insufficient_support" } };
        const percentile =
          typeof hit.percentile === "number" ? hit.percentile : Math.round(hit.score * 100);
        return { body: { status: "ok", score: hit.score, percentile } };
      },
    ],
    [
      "POST",
      /^\/v1\/consent\/revoke$/,
      ({ body }) =>
        revoke(
          typeof body.subject === "string" ? body.subject : "",
          strs(body.purposes),
          !!body.erase,
          typeof body.scope === "string" ? body.scope : undefined,
        ),
    ],
    [
      "GET PUT DELETE",
      /^\/v1\/consent\/([^/]+)$/,
      ({ m, p, q, body }) => {
        const s = p[0] ?? "";
        if (m === "DELETE")
          return revoke(
            s,
            (q.get("purposes") ?? "").split(",").filter(Boolean),
            ["1", "true"].includes(q.get("erase") ?? ""),
            q.get("scope") ?? undefined,
          );
        if (m === "GET") {
          const c = consentOf([s]);
          return {
            body: {
              subject: s,
              found: !!c,
              purposes: c?.purposes ?? [],
              denied: c?.denied ?? [],
              receipts: c?.receipts ?? [],
            },
          };
        }
        const map = obj(body.purposes);
        const grant = [...strs(body.grant), ...Object.keys(map).filter((k) => map[k] === true)].map(
          purposeName,
        );
        const deny = [...strs(body.deny), ...Object.keys(map).filter((k) => map[k] === false)].map(
          purposeName,
        );
        const bad = [...grant, ...deny].filter((x) => !PURPOSES.includes(x));
        if (bad.length) return fail(400, "invalid_purpose", `unknown purpose: ${bad.join(", ")}`);
        const cur = consentOf([s]) ?? { purposes: [], denied: [], receipts: [] };
        const purposes = [...new Set([...cur.purposes, ...grant])].filter((x) => !deny.includes(x));
        const changeId = `dev-consent-${++consentChanges}`;
        consent.set(s, {
          purposes,
          denied: [...new Set([...cur.denied, ...deny])].filter((x) => !grant.includes(x)),
          receipts: [
            ...cur.receipts,
            {
              id: changeId,
              scopes: [],
              purposes,
              verified: false,
              createdAt: now(),
              ...(typeof body.noticeVersion === "string"
                ? { noticeVersion: body.noticeVersion }
                : {}),
              ...(typeof body.region === "string" ? { region: body.region } : {}),
            },
          ],
        });
        erased.delete(s);
        return { status: 202, body: { status: "accepted", subject: s, purposes, changeId } };
      },
    ],
    ["POST", /^\/v1\/group$/, accept("group")],
    [
      "GET",
      /^\/v1\/groups$/,
      ({ q }) => {
        const after = q.get("after") ?? "";
        const limit = Number(q.get("limit") ?? 100) || 100;
        const ids = groupIds().filter((id) => id > after);
        const page = ids.slice(0, limit);
        return {
          body: {
            groups: page.map((id) => {
              const g = groupOf(id);
              return {
                groupId: id,
                kind: g?.kind ?? null,
                members: g?.members.length ?? 0,
                updatedAt: g?.updatedAt,
              };
            }),
            next: ids.length > limit ? (page.at(-1) ?? null) : null,
          },
        };
      },
    ],
    [
      "GET PUT DELETE",
      /^\/v1\/groups\/([^/]+)$/,
      ({ m, p, body }) => {
        const id = p[0] ?? "";
        const g = groupOf(id);
        if (m === "PUT") {
          const list = (v: unknown) =>
            arr(v)
              .map(subjectOf)
              .filter((x): x is string => !!x);
          const drop = list(body.removeMembers);
          const base = Array.isArray(body.members) ? list(body.members) : (g?.members ?? []);
          const kind = typeof body.kind === "string" ? body.kind : g?.kind;
          groups.set(id, {
            ...(kind ? { kind } : {}),
            traits: { ...g?.traits, ...obj(body.traits) },
            members: [...new Set([...base, ...list(body.addMembers)])].filter(
              (x) => !drop.includes(x),
            ),
            updatedAt: now(),
          });
          return { body: { groupId: id, ok: true } };
        }
        if (!g) return fail(404, "not_found", `no group ${id} in the fixtures or this session`);
        if (m === "DELETE") {
          groups.set(id, null);
          return { body: { groupId: id, deleted: true } };
        }
        return {
          body: {
            groupId: id,
            kind: g.kind ?? null,
            traits: g.traits,
            members: g.members.map((subject) => ({ subject })),
            memberCount: g.members.length,
            updatedAt: g.updatedAt,
          },
        };
      },
    ],
    [
      "POST",
      /^\/v1\/alias$/,
      ({ body }) => {
        const from = typeof body.anonymousId === "string" ? body.anonymousId : "";
        const to = typeof body.accountId === "string" ? body.accountId : "";
        if (!from || !to)
          return fail(400, "invalid_request", "anonymousId and accountId are required");
        const accountWasKnown = !!fxProfile(to) || traits.has(to) || !!seen.get(to);
        const eventsMoved = seen.get(from) ?? 0;
        traits.set(to, { ...traits.get(from), ...traits.get(to) });
        traits.delete(from);
        seen.set(to, (seen.get(to) ?? 0) + eventsMoved);
        seen.delete(from);
        return {
          body: { profileId: `dev-${to}`, merged: eventsMoved > 0, accountWasKnown, eventsMoved },
        };
      },
    ],
    [
      "POST",
      /^\/v1\/visitor-tokens$/,
      ({ body, rid }) => {
        const subject = typeof body.subject === "string" ? body.subject : "";
        if (!subject) return fail(400, "invalid_request", "subject is required");
        const ttl = Number(body.ttlSeconds) > 0 ? Number(body.ttlSeconds) : 3600;
        return {
          body: {
            // not signed: the dev edge accepts any visitor token
            token: `dev.${btoa(encodeURIComponent(subject))}`,
            header: "x-bivrotha-visitor",
            subject,
            expiresAt: new Date((o.now ?? Date.now)() + ttl * 1000).toISOString(),
            requestId: rid,
          },
        };
      },
    ],
    [
      "GET",
      /^\/v1\/limits$/,
      ({ rid }) => ({
        body: {
          // the edge's defaults; the dev edge enforces none of them
          maxBodyBytes: 262144,
          maxInflatedBytes: 1048576,
          maxJsonDepth: 12,
          maxBatchEvents: 100,
          maxAttributes: 200,
          maxStringChars: 4096,
          maxEventNameChars: 128,
          maxEventAgeSeconds: 2592000,
          maxFutureSeconds: 300,
          ratePerKeyPerSecond: 0,
          purposes: PURPOSES,
          requestId: rid,
        },
      }),
    ],
    [
      "GET",
      /^\/v1\/status$/,
      ({ rid }) => ({
        body: {
          status: "ok",
          region: "dev",
          version: o.version ?? "dev",
          endpoints: {},
          components: { ingest: "ok", engine: "ok" },
          requestId: rid,
        },
      }),
    ],
    ["GET POST", /^\/v1\/signals$/, () => ({ body: { signals: [] } })],
    [
      "GET",
      /^\/v1\/pixel$/,
      ({ q }) => {
        let events: Obj[];
        try {
          const b64 = (q.get("d") ?? "").replaceAll("-", "+").replaceAll("_", "/");
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          events = arr(obj(JSON.parse(new TextDecoder().decode(bytes))).events).map(obj);
        } catch {
          return fail(400, "invalid_json", "d is not base64url JSON {events:[...]}");
        }
        ingest("", events, false);
        return { raw: GIF };
      },
    ],
    [
      "GET",
      /^\/v1\/events\/([^/]+)$/,
      ({ p, rid }) => {
        const f = fates.get(p[0] ?? "");
        return f
          ? { body: { ...f.receipt, event: f.event, requestId: rid } }
          : fail(404, "not_found", "no event with that id in this dev session");
      },
    ],
    [
      "POST",
      /^\/v1\/events\/fates$/,
      ({ body, rid }) => {
        const ids = [...new Set(strs(body.ids))];
        if (!ids.length || ids.length > 1000)
          return fail(400, "invalid_request", "ids needs 1 to 1000 entries");
        const known = ids.flatMap((id) => fates.get(id)?.event ?? []);
        return {
          body: {
            events: known,
            unknown: ids.filter((id) => !fates.has(id)),
            clientIds: {},
            requestId: rid,
          },
        };
      },
    ],
    [
      "GET",
      /^\/v1\/events$/,
      ({ q, rid }) => {
        const status = q.get("status");
        const subject = q.get("subject");
        const events = [...fates.values()]
          .map((f) => f.event)
          .filter((e) => (!status || e.status === status) && (!subject || e.subject === subject))
          .reverse()
          .slice(0, Number(q.get("limit") ?? 100) || 100);
        return { body: { events, requestId: rid } };
      },
    ],
    ["POST", /^\/v1\/(?:events|batch|import)$/, accept("")],
    // the routes below answer the shape of the edge with nothing behind it: a dev session holds no
    // contacts, no app tokens and no handoffs, and says so as the edge would
    [
      "POST",
      /^\/v1\/alias\/batch$/,
      ({ body }) => ({ status: 202, body: { accepted: arr(body.aliases).length } }),
    ],
    [
      "POST",
      /^\/v1\/app-tokens$/,
      () => fail(400, "invalid_request", "dev edge issues no app tokens"),
    ],
    [
      "GET",
      /^\/v1\/app-tokens\/challenge$/,
      ({ rid }) => ({ body: { challenge: `dev-${rid}`, expiresAt: now() } }),
    ],
    [
      "GET",
      /^\/v1\/consent\/changes\/([^/]+)$/,
      ({ p }) => ({ body: { changeId: p[0], status: "applied" } }),
    ],
    ["PATCH", /^\/v1\/events\/([^/]+)$/, ({ p }) => ({ body: { id: p[0], status: "accepted" } })],
    // a dev session stores no catalog, no refund and no test profile of its own: these answer the
    // shape of the edge for a call that matched nothing
    [
      "POST",
      /^\/v1\/catalogs\/availability$/,
      ({ body }) => ({
        body: {
          updated: 0,
          unknown: arr(body.items).map((i) => String(obj(i).id ?? "")),
          appliedAt: now(),
        },
      }),
    ],
    [
      "PUT",
      /^\/v1\/catalogs\/signals$/,
      ({ body }) => ({
        body: { stored: 0, unknown: arr(body.signals).map((s) => String(obj(s).id ?? "")) },
      }),
    ],
    [
      "POST",
      /^\/v1\/consent\/batch$/,
      ({ body }) => {
        const rows = arr(body.rows);
        if (!rows.length || rows.length > 1000)
          return fail(400, "invalid_request", "rows needs 1 to 1000 entries");
        return {
          status: 202,
          body: {
            accepted: rows.length,
            rejected: 0,
            rows: rows.map((r, index) => ({
              index,
              subject: subjectOf(obj(r).subject) ?? "",
              status: "accepted",
              changeId: `dev-consent-${++consentChanges}`,
            })),
          },
        };
      },
    ],
    [
      "POST",
      /^\/v1\/consent\/lookup$/,
      ({ body }) => {
        const subjects = strs(body.subjects);
        if (!subjects.length || subjects.length > 1000)
          return fail(400, "invalid_request", "subjects needs 1 to 1000 entries");
        return {
          body: {
            results: subjects.map((subject) => {
              const c = consentOf([subject]);
              const state = (p: string) =>
                c?.purposes.includes(p) || p === "security"
                  ? "granted"
                  : c?.denied.includes(p)
                    ? "denied"
                    : "unset";
              return {
                subject,
                found: !!c,
                purposes: c?.purposes ?? [],
                denied: c?.denied ?? [],
                state: Object.fromEntries(PURPOSES.map((p) => [p, state(p)] as const)),
              };
            }),
          },
        };
      },
    ],
    [
      "POST",
      /^\/v1\/embed-tokens$/,
      () => fail(400, "invalid_request", "dev edge issues no embed tokens"),
    ],
    [
      "POST",
      /^\/v1\/events\/delete$/,
      ({ body }) => {
        const ids = strs(body.eventIds).filter((id) => fates.has(id));
        const dry = body.dryRun === true;
        if (!dry) for (const id of ids) fates.delete(id);
        return {
          body: {
            dryRun: dry,
            matched: ids.length,
            deleted: dry ? 0 : ids.length,
            subjects: 0,
            restorableUntil: null,
          },
        };
      },
    ],
    [
      "DELETE",
      /^\/v1\/events\/([^/]+)$/,
      ({ p }) => ({ body: { id: p[0], retracted: fates.delete(p[0] ?? "") } }),
    ],
    [
      "PUT DELETE",
      /^\/v1\/profiles\/fixtures$/,
      ({ m, body }) =>
        m === "PUT"
          ? { body: { written: 0, subjects: Object.keys(obj(body.fixtures)) } }
          : { body: { deleted: 0 } },
    ],
    [
      "GET",
      /^\/v1\/profiles\/([^/]+)\/next-questions$/,
      ({ p }) => ({ body: { subject: p[0], consent: "missing", questions: [] } }),
    ],
    [
      "GET",
      /^\/v1\/profiles\/([^/]+)\/why-not$/,
      ({ p, q }) => ({
        body: {
          subject: p[0],
          key: q.get("key") ?? "",
          present: false,
          reasons: [{ code: "never_observed" }],
          checkedAt: now(),
        },
      }),
    ],
    [
      "POST GET",
      /^\/v1\/refunds$/,
      ({ m }) =>
        m === "GET"
          ? { body: { items: [] } }
          : fail(400, "invalid_request", "dev edge stores no refunds"),
    ],
    ["DELETE", /^\/v1\/refunds\/([^/]+)$/, () => fail(404, "not_found", "no such refund")],
    [
      "POST",
      /^\/v1\/handoff\/issue$/,
      () => fail(400, "invalid_request", "dev edge issues no handoffs"),
    ],
    ["POST", /^\/v1\/handoff\/redeem$/, () => fail(404, "not_found", "no such handoff")],
    ["POST", /^\/v1\/predictions\/scores\/lookup$/, () => ({ body: { scores: [] } })],
    [
      "GET",
      /^\/v1\/profiles\/([^/]+)\/contacts$/,
      ({ p }) => ({ body: { subject: p[0], contacts: [] } }),
    ],
    [
      "DELETE",
      /^\/v1\/profiles\/([^/]+)\/contacts\/([^/]+)$/,
      () => fail(404, "not_found", "no such contact"),
    ],
    [
      "GET",
      /^\/v1\/profiles\/([^/]+)\/wearers$/,
      ({ p }) => ({
        body: {
          subject: p[0],
          wearers: [...wearers].filter(([k]) => k.startsWith(`${p[0]}/`)).map(([, w]) => w),
        },
      }),
    ],
    [
      "GET PUT DELETE",
      /^\/v1\/profiles\/([^/]+)\/wearers\/([^/]+)$/,
      ({ m, p, body }) => {
        const key = `${p[0]}/${p[1]}`;
        if (m === "PUT") wearers.set(key, { wearerId: p[1], ...body });
        const w = wearers.get(key);
        if (m === "DELETE") wearers.delete(key);
        return w
          ? { body: m === "DELETE" ? { deleted: true } : w }
          : fail(404, "not_found", "no such wearer");
      },
    ],
    ["GET", /^\/v1\/recommend$/, () => fail(400, "invalid_request", "use POST /v1/recommend")],
    ["GET", /^\/v1\/rules$/, () => ({ body: { rules: [] } })],
    ["DELETE", /^\/v1\/visitor-tokens$/, () => ({ status: 202, body: { status: "accepted" } })],
    [
      "POST",
      /^\/v1\/visitor-tokens\/revoke$/,
      () => ({ status: 202, body: { status: "accepted" } }),
    ],
    ["GET", /^\/v1\/whoami$/, () => ({ body: { mode: "dev", property: "dev" } })],
    ["POST", /^\/v1\/identify$/, accept("identify")],
    ["POST", /^\/v1\/traits$/, accept("traits")],
    ["POST", /^\/v1\/traits\/batch$/, accept("traits")],
    // usage beacons are counted by the real edge and answered with a bare 202
    ["POST", /^\/v1\/flags\/usage$/, () => ({ status: 202, body: { status: "accepted" } })],
    ["GET", /^\/v1\/import\/status$/, () => ({ body: { imports: [] } })],
    ["POST", /^\/v1\/recommend\/batch$/, () => ({ body: { results: [] } })],
  ];

  /** Whether the dev edge answers `method path` (the OpenAPI parity test). */
  const answers = (method: string, path: string): boolean =>
    routes.some(([ms, re]) => ms.split(" ").includes(method.toUpperCase()) && re.test(path));

  function handle(req: DevRequest): DevResponse {
    const h = req.headers ?? {};
    const header = (k: string): string => {
      const v = h[k];
      return (Array.isArray(v) ? v[0] : v) ?? "";
    };
    const rid = header("x-request-id") || `dev-req-${++requests}`;
    const url = new URL(req.url, "http://localhost");
    // test mode (DX-94): ?test=1 or X-Bivrotha-Test: 1 is echoed as the edge does, `Bivrotha-Test: 1`
    const isTest = /^(1|true)$/i.test(
      header("x-bivrotha-test") || url.searchParams.get("test") || "",
    );
    const headers = { ...CORS, "x-request-id": rid, ...(isTest ? { "bivrotha-test": "1" } : {}) };
    const send = (out: Out): DevResponse => {
      if (out.sse)
        return {
          status: 200,
          headers: { "content-type": "text/event-stream", "cache-control": "no-store", ...headers },
          body: "",
          sse: out.sse,
        };
      if (out.raw)
        return {
          status: 200,
          headers: { "content-type": "image/gif", "cache-control": "no-store", ...headers },
          body: out.raw,
        };
      const etag = out.etag ? etagOf(out.body) : "";
      if (etag && header("if-none-match") === etag)
        return { status: 304, headers: { etag, ...headers }, body: "" };
      return {
        status: out.status ?? 200,
        headers: { "content-type": "application/json", ...(etag ? { etag } : {}), ...headers },
        body: JSON.stringify(out.body ?? {}),
      };
    };
    const m = req.method.toUpperCase();
    if (m === "OPTIONS") return { status: 204, headers, body: "" };
    for (const [methods, re, fn] of routes) {
      const hit = methods.split(" ").includes(m) ? re.exec(url.pathname) : null;
      if (!hit) continue;
      let body: Obj = {};
      let p: string[];
      try {
        p = hit.slice(1).map((x) => decodeURIComponent(x));
        if (req.body?.trim()) body = obj(JSON.parse(req.body));
      } catch {
        return send(fail(400, "invalid_json", "body is not JSON"));
      }
      return send(fn({ m, q: url.searchParams, p, body, rid }));
    }
    return send(fail(404, "not_found", `dev edge has no ${m} ${url.pathname}`));
  }

  /** What an open stream should write now ("" when nothing is new); moves its cursor. */
  function poll(s: Sse): string {
    if (s.kind === "flags") {
      const doc = flagsDoc();
      const etag = etagOf(doc);
      if (etag === s.cursor) return "";
      s.cursor = etag;
      return `id: ${etag}\nevent: flags\ndata: ${JSON.stringify(doc)}\n\n`;
    }
    const after = Number(s.cursor) || 0;
    const rows = changes.filter(
      (c) => Number(c.id) > after && (!s.subject || c.subject === s.subject),
    );
    s.cursor = String(changes.length);
    return rows.map((c) => `id: ${c.id}\nevent: change\ndata: ${JSON.stringify(c)}\n\n`).join("");
  }

  /** The fixtures plus what this session learned (identify, traits, preferences, consent, groups). */
  function snapshot(): Fixtures {
    const out = copy(o.fixtures);
    const profiles: Obj = { ...out.profiles };
    for (const s of erased) delete profiles[s];
    for (const [s, t] of traits) {
      const cur = obj(profiles[s]);
      if (Object.keys(t).length) profiles[s] = { ...cur, traits: { ...obj(cur.traits), ...t } };
    }
    for (const [s, p] of prefs)
      profiles[s] = {
        ...obj(profiles[s]),
        preferences: Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.value])),
      };
    const cons: Obj = { ...out.consent };
    for (const [s, c] of consent) cons[s] = { purposes: c.purposes, denied: c.denied };
    const grp: Obj = { ...out.groups };
    for (const [id, g] of groups) {
      if (g)
        grp[id] = { ...(g.kind ? { kind: g.kind } : {}), traits: g.traits, members: g.members };
      else delete grp[id];
    }
    return {
      ...out,
      ...(Object.keys(profiles).length ? { profiles } : {}),
      ...(Object.keys(cons).length ? { consent: cons } : {}),
      ...(Object.keys(grp).length ? { groups: grp } : {}),
    };
  }

  return { handle, poll, snapshot, answers };
}

export type DevEdge = ReturnType<typeof createDevEdge>;
