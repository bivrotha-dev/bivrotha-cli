import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const KINDS = ["access", "delete", "opt_out", "rectify", "restrict", "object", "portability"];
const REASONS = [
  "unverifiable",
  "duplicate",
  "manifestly_unfounded",
  "excessive",
  "legal_obligation",
  "legal_claim",
  "withdrawn_by_subject",
  "not_our_data",
  "other",
];
const BULK_KINDS = ["delete", "opt_out"];
const KEYS_URL = "https://bivrotha.com/.well-known/bivrotha-evidence-keys.json";
const METHODS = [
  "session",
  "password",
  "email_code",
  "sms_code",
  "sso",
  "document",
  "support_agent",
  "other",
];

export const DSR_HELP = `bivrotha dsr create --subject <ref> [--kind ${KINDS.join("|")}] [--property <id>] [--group <id>]
  [--jurisdiction gdpr|us_ca|ca_qc_law25|...] [--verified-method ${METHODS.join("|")}]
  [--verified-by <who>] [--verified-at <ISO time>] [--due-at <ISO time>] [--hold]
  [--retain event[*]:basis:YYYY-MM-DD,...]   delete: records kept under a legal basis
  [--set key=value,...] [--unset key,...] [--remove-id type:value,...]   rectify
  [--purposes advertising,...]   object
  [--include-owned [--owner <catalog owner id>]]   delete: also erase the catalog items owned by
      the subject (or --owner); access: link the owner export. Without it the answer's ownedItems
      says how many catalog items are under that id and none is erased.
      File a data-subject request (default kind: delete). <ref> is any subject reference:
      an id as sent on events, account:42, anon:..., email:a@b.co, hashed_email:<sha256>,
      phone:+15551234567, hashed_phone:<sha256>, a profile id or ext:<namespace>:<id>.
      --group files it about a group (a store): alone, the whole group (access or delete); with
      --subject, that person in that group only. Same as \`bivrotha group export|erase\`.
      One case is filed with one request per property the person is known on. You have
      verified the person: nobody is contacted. --verified-by defaults to "cli",
      --verified-at to now.
bivrotha dsr reject|cancel|hold|release <requestId | caseId> [--reason <code>] [--note text]
  [--until <ISO time>]
      decide a request: reject or cancel end it (signed evidence, what its intake blocked is handed
      back); hold stops it until release (or --until). --reason is one of ${REASONS.join(", ")};
      it is required except for release.
bivrotha dsr extend <requestId | caseId> --to <ISO time> --reason <text> [--force]
      move the deadline out within the jurisdiction's longest extension (--force goes past it)
bivrotha dsr jurisdictions      the table: days to answer, longest extension, legal basis
bivrotha dsr ls [--status received|in_progress|on_hold|completed|rejected|cancelled] [--overdue]
  [--kind k] [--channel api|member|drop|portal] [--jurisdiction code] [--case <caseId>]
  [--cases] [--limit n] [--cursor c]      requests, newest first; --cases lists one row per case
bivrotha dsr get <requestId | caseId> [--evidence --out evidence.json]
      status, deadline, signed evidence, the export (access); --evidence writes the signed
      evidence envelope of a completed request to a file for \`dsr verify\`
bivrotha dsr export <requestId | caseId> --out file.ndjson [--html] [--ttl seconds]
      the complete subject export of an access request or case, streamed to the file (every
      consent receipt and change, profile, features, identifiers, every event, audiences, who
      received the data; the last line is the summary). --html writes one printable page.
bivrotha dsr verify <file> [--keys <url | file>] [--audit export.ndjson]
      checks signed evidence offline: exit 0 prints the key, request and audit head; exit 1
      prints why (signature mismatch ...). <file> is the envelope, or a \`dsr get\` answer.
      --keys defaults to ${KEYS_URL}; --audit also finds the audit head in an audit export.
bivrotha dsr bulk --kind delete|opt_out --file subjects.txt [--property <id>] [--jurisdiction j]
  [--wait]       one subject reference per line (up to 10,000); one case per person
bivrotha dsr bulk-status [<jobId>] [--limit n] [--cursor c]   progress and results; no id lists jobs`;

// shortcut: the shared parser (args.ts VALUED) does not know these flags yet, so `--kind delete`
// reaches us as a switch plus a positional. Their values are read back from the positionals in
// flag order; `--kind=delete` already parses. Inert once the flags are added to VALUED.
const OWN = [
  "--kind",
  "--group",
  "--jurisdiction",
  "--verified-method",
  "--verified-by",
  "--verified-at",
  "--case",
  "--keys",
  "--audit",
  "--file",
  "--ttl",
  "--due-at",
  "--retain",
  "--set",
  "--unset",
  "--remove-id",
  "--purposes",
  "--reason",
  "--note",
  "--until",
  "--to",
  "--channel",
  "--owner",
];

/** Values of this command's flags, however they were written. `rest` is what remains positional. */
export function dsrFlags(a: Args, from: number): { v: Map<string, string>; rest: string[] } {
  const rest = a.pos.slice(from);
  const v = new Map<string, string>();
  for (const [k, val] of a.flags) {
    if (!OWN.includes(k)) continue;
    const s = typeof val === "string" ? val : rest.shift();
    if (s === undefined) throw usage(`${k} needs a value`);
    v.set(k, s);
  }
  return { v, rest };
}

const oneOf = (flag: string, v: string, allowed: readonly string[]): string => {
  if (!allowed.includes(v)) throw usage(`${flag} ${allowed.join("|")}`);
  return v;
};

/** POST /dsr body from the flags. */
export function createBody(a: Args, org: string | undefined, now = new Date()) {
  const { v, rest } = dsrFlags(a, 2);
  if (rest.length) throw usage(`unexpected argument: ${rest[0]}\n${DSR_HELP}`);
  const subject = str(a, "--subject");
  const group = v.get("--group");
  if (!subject && !group)
    throw usage("bivrotha dsr create --subject <ref> [--kind delete] | --group <id>");
  if (!org) throw new CliError("no org: pass --org or set one in the profile", EXIT.USAGE);
  const method = v.get("--verified-method");
  const by = v.get("--verified-by");
  const at = v.get("--verified-at");
  if (!method && (by || at)) throw usage("--verified-by and --verified-at need --verified-method");
  if (at && Number.isNaN(Date.parse(at))) throw usage("--verified-at must be an ISO time");
  const property = str(a, "--property");
  const jurisdiction = v.get("--jurisdiction");
  const dueAt = v.get("--due-at");
  if (dueAt && Number.isNaN(Date.parse(dueAt))) throw usage("--due-at must be an ISO time");
  const retain = v
    .get("--retain")
    ?.split(",")
    .map((r) => {
      const [eventName, basis, until] = r.split(":");
      if (!eventName || !basis || !until) throw usage("--retain event[*]:basis:YYYY-MM-DD,...");
      return { eventName, basis, until };
    });
  const pairs = (flag: string) =>
    (v.get(flag) ?? "")
      .split(",")
      .filter(Boolean)
      .map((p) => {
        const i = p.indexOf("=");
        if (i < 1) throw usage(`${flag} key=value,...`);
        return [p.slice(0, i), p.slice(i + 1)] as const;
      });
  const traits = {
    ...Object.fromEntries(pairs("--set")),
    ...Object.fromEntries(
      (v.get("--unset") ?? "")
        .split(",")
        .filter(Boolean)
        .map((k) => [k, null]),
    ),
  };
  const identifiers = (v.get("--remove-id") ?? "")
    .split(",")
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf(":");
      if (i < 1) throw usage("--remove-id type:value,...");
      return { type: p.slice(0, i), value: p.slice(i + 1), op: "remove" };
    });
  const purposes = v.get("--purposes")?.split(",").filter(Boolean);
  const owner = v.get("--owner");
  if (owner && !has(a, "--include-owned")) throw usage("--owner needs --include-owned");
  return {
    orgId: org,
    kind: oneOf("--kind", v.get("--kind") ?? "delete", KINDS),
    ...(subject ? { subject } : {}),
    ...(group ? { group } : {}),
    ...(property ? { propertyId: property } : {}),
    ...(jurisdiction ? { jurisdiction } : {}),
    ...(dueAt ? { dueAt: new Date(dueAt).toISOString() } : {}),
    ...(has(a, "--hold") ? { hold: true } : {}),
    ...(retain?.length ? { retain } : {}),
    ...(Object.keys(traits).length || identifiers.length
      ? {
          rectify: {
            ...(Object.keys(traits).length ? { traits } : {}),
            ...(identifiers.length ? { identifiers } : {}),
          },
        }
      : {}),
    ...(purposes?.length ? { purposes } : {}),
    ...(has(a, "--include-owned") ? { includeOwned: true, ...(owner ? { owner } : {}) } : {}),
    ...(method
      ? {
          verified: {
            method: oneOf("--verified-method", method, METHODS),
            at: at ? new Date(at).toISOString() : now.toISOString(),
            by: by ?? "cli",
          },
        }
      : {}),
  };
}

const b64 = (s: string): Uint8Array => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const same = (a: unknown, b: unknown): boolean => {
  if (a === null || typeof a !== "object" || b === null || typeof b !== "object") return a === b;
  const ka = Object.keys(a);
  return (
    Array.isArray(a) === Array.isArray(b) &&
    ka.length === Object.keys(b).length &&
    ka.every((k) => k in b && same((a as never)[k], (b as never)[k]))
  );
};

interface Jwk {
  kid: string;
  x: string;
}
interface Envelope {
  format?: string;
  kid?: string;
  alg?: string;
  signed?: string;
  signature?: string;
  body?: { evidence?: { request_id?: string; completed_ms?: number }; audit_head?: unknown };
}
export type Verdict =
  | { ok: true; kid: string; requestId: string; completedMs: number; auditHead: unknown }
  | { ok: false; reason: string };

/**
 * Offline check of a `bivrotha.dsr-evidence.v2` envelope against a key set (the same rules as
 * `verifyDsrEvidence` of the node SDK): Ed25519 over the exact bytes of `signed`, then
 * `body` must be the parsed copy of them.
 */
export async function verifyEvidence(env: Envelope, keys: { keys?: Jwk[] }): Promise<Verdict> {
  const bad = (reason: string): Verdict => ({ ok: false, reason });
  const { signed, signature } = env ?? {};
  if (typeof signed !== "string" || !signature || !env.body) return bad("not an evidence envelope");
  if (env.format !== "bivrotha.dsr-evidence.v2") return bad("unsupported format");
  if (env.alg !== "ed25519") return bad("unsupported algorithm");
  const jwk = keys.keys?.find((k) => k.kid === env.kid);
  if (!jwk) return bad("unknown key");
  let ok = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "OKP", crv: "Ed25519", x: jwk.x },
      "Ed25519",
      false,
      ["verify"],
    );
    ok = await crypto.subtle.verify("Ed25519", key, b64(signature), b64(signed));
  } catch {
    return bad("signature mismatch");
  }
  if (!ok) return bad("signature mismatch");
  let parsed: Envelope["body"];
  try {
    parsed = JSON.parse(new TextDecoder().decode(b64(signed)));
  } catch {
    return bad("signed bytes are not JSON");
  }
  if (!same(parsed, env.body)) return bad("body differs from the signed bytes");
  return {
    ok: true,
    kid: env.kid as string,
    requestId: String(parsed?.evidence?.request_id ?? ""),
    completedMs: Number(parsed?.evidence?.completed_ms ?? 0),
    auditHead: parsed?.audit_head ?? null,
  };
}

/** The envelopes in a file: an envelope, a `dsr get` answer with `evidence`, or a list of them. */
function envelopesIn(doc: unknown): Envelope[] {
  const d = (doc && typeof doc === "object" && "evidence" in doc ? doc.evidence : doc) as unknown;
  const list = Array.isArray(d) ? d : [d];
  if (!list.length || list.some((x) => x === null || typeof x !== "object"))
    throw new CliError("no evidence in the file (is the request completed?)", EXIT.INVALID);
  return list as Envelope[];
}

const readJson = (path: string, what: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new CliError(
      `cannot read ${what} ${path}: ${err instanceof Error ? err.message : err}`,
      EXIT.USAGE,
    );
  }
};

/** `dsr verify`: exit 0 and a line per envelope when all verify, else a CliError naming why. */
async function verify(e: Env): Promise<undefined> {
  const a = e.args;
  const file = need(a, 2, "bivrotha dsr verify <file> [--keys url|file] [--audit export.ndjson]");
  const { v } = dsrFlags(a, 3);
  const src = v.get("--keys") ?? KEYS_URL;
  let keys: { keys?: Jwk[] };
  if (/^https?:\/\//.test(src)) {
    const r = await e.fetch(src).catch((err: unknown) => {
      throw new CliError(
        `cannot fetch ${src}: ${err instanceof Error ? err.message : err}`,
        EXIT.UNAVAILABLE,
      );
    });
    if (!r.ok) throw new CliError(`cannot fetch ${src}: HTTP ${r.status}`, EXIT.UNAVAILABLE);
    keys = (await r.json()) as { keys?: Jwk[] };
  } else keys = readJson(src, "keys") as { keys?: Jwk[] };
  const audit = v.get("--audit");
  const auditLines = audit
    ? readFileSync(audit, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { seq?: number; hash?: string })
    : null;
  for (const env of envelopesIn(readJson(file, "file"))) {
    const r = await verifyEvidence(env, keys);
    if (!r.ok) throw new CliError(`evidence not valid: ${r.reason}`);
    const head = r.auditHead as { seq?: number; hash?: string } | null;
    const at = new Date(r.completedMs).toISOString();
    const h = head ? `${head.seq} ${head.hash}` : "none";
    e.io.out(`OK key ${r.kid} request ${r.requestId} completed ${at} audit head ${h}\n`);
    if (auditLines && head) {
      const line = auditLines.find((l) => l.seq === head.seq);
      if (!line || line.hash !== head.hash)
        throw new CliError(`evidence not valid: audit head ${head.seq} is not in ${audit}`);
      e.io.out(`audit head ${head.seq} found in ${audit}\n`);
    }
  }
  return undefined;
}

const outFile = (a: Args): string => {
  const f = str(a, "--out") ?? str(a, "-o");
  if (!f) throw usage("--out <file>");
  return f;
};

/** `dsr export`: asks for the link, then streams the file to disk as it arrives. */
async function exportFile(e: Env): Promise<undefined> {
  const a = e.args;
  const id = need(a, 2, "bivrotha dsr export <requestId | caseId> --out file.ndjson [--html]");
  const out = outFile(a);
  const { v } = dsrFlags(a, 3);
  const c = client(e.ctx(), e.fetch);
  const ttl = v.get("--ttl");
  const html = has(a, "--html");
  const link = (await c.mgmt("POST", `dsr/${encodeURIComponent(id)}/export`, {
    body: {
      orgId: e.ctx().org,
      format: html ? "html" : "ndjson",
      ...(ttl ? { ttlSeconds: Number(ttl) } : {}),
    },
  })) as { url: string };
  const r = await c.fetch(link.url);
  if (!r.ok || !r.body)
    throw new CliError(
      `download failed: HTTP ${r.status}`,
      r.status === 403 ? EXIT.AUTH : EXIT.ERROR,
    );
  writeFileSync(out, "");
  const dec = new TextDecoder();
  const reader = r.body.getReader();
  let tail = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = dec.decode(value, { stream: true });
      appendFileSync(out, text);
      tail = (tail + text).slice(-400);
    }
  } catch (err) {
    rmSync(out, { force: true });
    throw new CliError(
      `download cut short: ${err instanceof Error ? err.message : err}`,
      EXIT.UNAVAILABLE,
    );
  }
  if (!html && !tail.includes('"type":"summary"')) {
    const why = tail.includes('"export_failed"') ? "export_failed" : "incomplete";
    throw new CliError(`the export in ${out} has no summary line (${why})`);
  }
  e.io.out(`wrote ${out}\n`);
  return undefined;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The subject references of a file: one per line, blank lines skipped. */
export const subjectsOf = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

export async function dsr(e: Env): Promise<unknown> {
  const a = e.args;
  const c = () => client(e.ctx(), e.fetch);
  const sub = need(
    a,
    1,
    "bivrotha dsr create|ls|get|reject|cancel|hold|release|extend|jurisdictions",
  );
  if (sub === "create" || sub === "new")
    return c().mgmt("POST", "dsr", { body: createBody(a, e.ctx().org) });
  if (sub === "jurisdictions") return c().mgmt("GET", "dsr/jurisdictions");
  if (sub === "reject" || sub === "cancel" || sub === "hold" || sub === "release") {
    const id = need(a, 2, `bivrotha dsr ${sub} <requestId | caseId> --reason <code>`);
    const { v } = dsrFlags(a, 3);
    const reason = v.get("--reason");
    if (sub !== "release" && !reason) throw usage(`--reason ${REASONS.join("|")}`);
    if (reason) oneOf("--reason", reason, REASONS);
    const until = v.get("--until");
    if (until && (sub !== "hold" || Number.isNaN(Date.parse(until))))
      throw usage("--until is an ISO time, for hold");
    const note = v.get("--note");
    return c().mgmt("POST", `dsr/${encodeURIComponent(id)}/decision`, {
      body: {
        orgId: e.ctx().org,
        decision: sub,
        ...(reason ? { reasonCode: reason } : {}),
        ...(note ? { note } : {}),
        ...(until ? { holdUntil: new Date(until).toISOString() } : {}),
      },
    });
  }
  if (sub === "extend") {
    const id = need(
      a,
      2,
      "bivrotha dsr extend <requestId | caseId> --to <ISO time> --reason <text>",
    );
    const { v } = dsrFlags(a, 3);
    const to = v.get("--to");
    const why = v.get("--reason");
    if (!to || Number.isNaN(Date.parse(to)) || !why)
      throw usage("bivrotha dsr extend <id> --to <ISO time> --reason <text> [--force]");
    return c().mgmt("PATCH", `dsr/${encodeURIComponent(id)}`, {
      body: {
        orgId: e.ctx().org,
        extendedTo: new Date(to).toISOString(),
        extensionReason: why,
        ...(has(a, "--force") ? { force: true } : {}),
      },
    });
  }
  if (sub === "ls" || sub === "list") {
    const { v } = dsrFlags(a, 2);
    const query: Record<string, string> = {};
    for (const flag of ["--kind", "--channel", "--jurisdiction"] as const) {
      const value = v.get(flag);
      if (value) query[flag.slice(2)] = value;
    }
    for (const [flag, name] of [
      ["--status", "status"],
      ["--limit", "limit"],
      ["--cursor", "cursor"],
    ] as const) {
      const s = str(a, flag);
      if (s) query[name] = s;
    }
    const caseId = v.get("--case");
    if (caseId) query.caseId = caseId;
    if (has(a, "--overdue")) query.overdue = "true";
    if (has(a, "--cases")) query.group = "case";
    return c().mgmt("GET", "dsr", { query });
  }
  if (sub === "get" || sub === "show") {
    const id = need(a, 2, "bivrotha dsr get <requestId | caseId> [--evidence --out file]");
    const got = (await c().mgmt("GET", `dsr/${encodeURIComponent(id)}`)) as {
      evidence?: unknown;
    };
    if (!has(a, "--evidence")) return got;
    if (!got.evidence)
      throw new CliError(`no evidence yet: request ${id} is not completed`, EXIT.INVALID);
    const file = outFile(a);
    writeFileSync(file, `${JSON.stringify(got.evidence, null, 2)}\n`);
    e.io.out(`wrote ${file}\n`);
    return undefined;
  }
  if (sub === "export") return exportFile(e);
  if (sub === "verify") return verify(e);
  if (sub === "bulk") {
    const { v } = dsrFlags(a, 2);
    const file = v.get("--file");
    const kind = oneOf("--kind", v.get("--kind") ?? "", BULK_KINDS);
    if (!file) throw usage("bivrotha dsr bulk --kind delete --file subjects.txt");
    const subjects = subjectsOf(readFileSync(file, "utf8"));
    if (!subjects.length) throw usage(`${file} has no subjects`);
    const org = e.ctx().org;
    if (!org) throw new CliError("no org: pass --org or set one in the profile", EXIT.USAGE);
    const property = str(a, "--property");
    const jurisdiction = v.get("--jurisdiction");
    const started = (await c().mgmt("POST", "dsr/bulk", {
      body: {
        orgId: org,
        kind,
        subjects,
        ...(property ? { propertyId: property } : {}),
        ...(jurisdiction ? { jurisdiction } : {}),
      },
    })) as { jobId: string };
    if (!has(a, "--wait")) return started;
    for (;;) {
      const job = (await c().mgmt("GET", `dsr/bulk/${started.jobId}`, {
        query: { limit: 1 },
      })) as { status: string; failed: number };
      if (job.status !== "queued" && job.status !== "running") {
        if (job.status === "failed" || job.status === "cancelled")
          throw new CliError(`bulk job ${started.jobId} ${job.status}`);
        return job;
      }
      await sleep(2000);
    }
  }
  if (sub === "bulk-status") {
    const id = a.pos[2];
    const query: Record<string, string> = {};
    for (const [flag, name] of [
      ["--limit", "limit"],
      ["--cursor", "cursor"],
    ] as const) {
      const s = str(a, flag);
      if (s) query[name] = s;
    }
    return c().mgmt("GET", id ? `dsr/bulk/${encodeURIComponent(id)}` : "dsr/bulk", { query });
  }
  throw usage(
    "bivrotha dsr create|ls|get|reject|cancel|hold|release|extend|jurisdictions|export|verify|bulk|bulk-status",
  );
}

export const command: Command = {
  names: ["dsr"],
  run: dsr,
  summary:
    "dsr create|ls|get|reject|cancel|hold|release|extend|jurisdictions|export|verify|bulk|bulk-status   data-subject requests, decisions, deadlines, full export, evidence check, bulk",
  help: { dsr: DSR_HELP },
  complete: { dsr: ["create", "ls", "get", "export", "verify", "bulk", "bulk-status"] },
};
