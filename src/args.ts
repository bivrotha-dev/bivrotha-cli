/** Stable exit codes (CLI-10). Documented in the README; never renumber. */
export const EXIT = {
  OK: 0,
  ERROR: 1,
  /** Bad usage. Also "changes present" for `plan --detailed-exitcode` (Terraform convention). */
  USAGE: 2,
  AUTH: 3,
  NOT_FOUND: 4,
  INVALID: 5,
  UNAVAILABLE: 6,
  /** plan/apply: sensitive changes need a second approver (CFG-8). */
  APPROVAL: 7,
} as const;

export class CliError extends Error {
  readonly code: number;
  /** Seconds the server asked the caller to wait (a 429's retryAfter), when it said. */
  readonly retryAfter?: number;
  constructor(message: string, code: number = EXIT.ERROR, retryAfter?: number) {
    super(message);
    this.code = code;
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
  }
}
export const usage = (m: string) => new CliError(`usage: ${m}`, EXIT.USAGE);

/** Flags that take a value. Everything else starting with "-" is a boolean switch. */
const VALUED = new Set([
  "--class",
  "--confirm",
  "--content-type",
  "--dataset",
  "--delete",
  "--group-id",
  "--groups",
  "--interest-context",
  "--mapping",
  "--min-duration",
  "--path-prefix",
  "--why-not",
  "--derived-from", // RC-113: catalogs put
  "--dimension", // RC-112: recommend demand
  "--min-interested",
  "--redirect-after",
  "--route",
  "--scale",
  "--scope-property",
  "--set",
  "--silent-minutes",
  "--stale-days",
  "--status-code",
  "--ttl-seconds",
  "--updated-after",
  "--api",
  "--status-url",
  "--component",
  "--test-mode",
  "--guest-retention-days",
  "--shared-device-weight",
  "--edge",
  "--org",
  "--property",
  "--pack",
  "--token",
  "--profile",
  "--overlap-hours",
  "--env",
  "--env-space",
  "--output",
  "-o",
  "--out",
  "--format",
  // AJ-28: audience export
  "--columns",
  "--channel",
  "--dedupe",
  "--registry",
  "--map",
  "--target",
  "--plan",
  "--slot",
  "--purpose",
  "--actor-kind",
  "--actor-id",
  "--actor-on-behalf-of",
  "--seq",
  "--limit",
  "--effects",
  "--import-id",
  "-m",
  "--message",
  "--sdk",
  "--sdk-version",
  "--email",
  "--request-id",
  "--days",
  "--name",
  "--subject",
  "--status",
  "--on-resume",
  "--event",
  "--follow",
  "--request",
  "--from",
  "--to",
  "--grain",
  "--steps",
  "--window",
  "--cut-over-at",
  "--sql",
  "--data",
  "--file",
  "-f",
  "--allowed-host",
  "--port",
  "--forward-to",
  "--secret",
  "--signature",
  "--cmp",
  "--kid",
  "--timestamp",
  "--sign-key",
  "--schemas",
  "--src",
  "--lang",
  "--framework",
  "--interval",
  "--kinds",
  "--tolerance",
  "--expires",
  "--bind",
  "--k-min",
  "--role",
  "--scopes",
  "--timeout",
  "--severity",
  "--description",
  "--request-id",
  "--contact",
  "--include",
  "--source",
  "--method", // identity merges / unmerge (EV-84)
  "--trace-id",
  "--receipt",
  "--catalog",
  // MK-73: catalogs availability --id <item> [--stock n] [--external-id x]
  "--id",
  "--stock",
  "--external-id",
  "--preset",
  "--check",
  "--call",
  "--var",
  "--on-drift",
  "--resume",
  "--markdown",
  "--confirm-env",
  "--comment",
  "--reason",
  "--ids",
  "--flag",
  "--ship",
  "--body",
  "--session",
  "--preferences",
  "--by",
  "--deny",
  "--item",
  "--measure",
  "--notice",
  "--age-band",
  "--guardian-ref",
  "--guardian-method",
  "--region",
  "--country",
  "--subdivision",
  "--strategy",
  "--event-id",
  "--amount",
  "--currency",
  "--tz",
  "--count-by",
  "--price-bands",
  "--cohort",
  "--threshold",
  "--trait-at",
  "--segment-at",
  "--since",
  "--until",
  "--types",
  "--cursor",
  "--log",
  "--actor-type",
  "--token-id",
  "--request-id",
  "--after-seq",
  "--key",
  "--relay-id",
  "--hours",
  "--minutes",
  "--recent",
  "--event-name",
  "--revision",
  "--replaced-by",
  "--after",
  "--conversion",
  "--segments",
  "--k",
  "--horizon",
  "--outcomes",
  "--dp-epsilon",
  "--ref",
  "--context",
  "--scope",
  "--trait-property",
  "--anonymous-id",
  "--account-id",
  "--consent",
  "--sort",
  "--search",
  "--domain",
  "--sensitivity",
  "--change",
  "--state",
  "--match",
  "--source-path",
  "--node",
  "--weight",
  "--value-map",
  "--parent",
  "--depth",
  "--label",
  "--purposes",
  "--explicit-consent",
  "--half-life-days",
  "--extra-values",
  "--value-alias",
  "--inferable",
  "--seed",
  "--min-cosine",
  "--save",
  "--attributes",
  "--audience",
  "--group",
  "--ttl",
  "--group-match",
  "--filter",
  "--direction",
  "--url",
  "--project",
  "--only",
  "--fixtures",
  "--config",
  "--record",
  "--record-fixtures",
  "--target-file",
  "--split",
  "--expires-days",
  "--expires-in",
  "--actor",
  "--action",
  "--names",
  "--days",
  "--outcome",
  "--stage", // debug traces (OP-34)
  "--full",
  "--environment",
  "--redact",
  "--rpm",
  "--interests-limit",
  "--interests-prefix",
  "--min-score",
  "--last-events-limit",
  "--kind",
  "--member",
  "--trait",
  "--set-once",
  "--inc",
  "--append",
  "--remove",
  "--unset",
  "--locale",
  "--item-field",
  "--list-version",
  "--found-at",
  "--subjects-file",
  "--subjects",
  "--mode",
  "--score-delta",
  "--percentile-delta",
  "--interest-threshold",
  "--id-token-file",
  "--issuer",
  "--subject-pattern",
  "--claim",
  "--max-ttl-seconds",
  "--origins",
  "--app-ids",
  "--tags",
  "--allowed-events",
  "--allowed-ips",
  "--schema-mode",
  "--rate-per-second",
  "--daily-budget",
  "--skew-correction",
  "--interest-signal",
  "--role-signal",
  "--wearer",
  "--locale",
  "--for-self",
  "--recipient",
  // aspects list filters (PF-55) and aspects list --fields (PF-Q13)
  "--type",
  "--sources",
  "--pii",
  "--overridden",
  "--enabled",
  "--fields",
  // flags read with str() by commands whose merges dropped them from this list
  "--active-hours",
  "--api-version",
  "--approval",
  "--at",
  "--biome",
  "--bucket",
  "--confidence",
  "--credential",
  "--dedupe-key",
  "--diff",
  "--effects",
  "--expires-at",
  "--export-file",
  "--from-id",
  "--group-by",
  "--group-kind",
  "--if-version",
  "--job",
  "--keys",
  "--max-rejects",
  "--meter",
  "--metric",
  "--min-weight",
  "--note",
  "--notice-version",
  "--offset",
  "--origin",
  "--params",
  "--prefix",
  "--query",
  "--register",
  "--replace-id",
  "--rule",
  "--schedule",
  "--search-id",
  "--set-at-column",
  "--tables",
  "--timeout-ms",
  "--to-id",
  "--top",
  "--traits",
  "--ttl-days",
  "--ttl-hours",
  "--unit",
  // read your own write (PF-7)
  "--uses",
  "--relation",
  "--after-event",
  "--wait-ms",
  // aspects list --computed rule,event,none (PF-44)
  "--computed",
  // dev seed and recommend --simulate (RC-88)
  "--items",
  "--sessions",
  "--simulate",
  // catalog-items list filters (RC-35) and replace owner (RC-37)
  "--owner",
  "--category",
  "--brand",
  "--available",
  "--taxonomy-source",
  "--updated-since",
  "--count",
  // audiences (AJ-22, AJ-31)
  "--param",
  "--template",
  "--vertical",
  "--emit",
  // aspects map set (PF-52)
  "--aspect",
  // events about a group, and group roll-ups (EV-92, EV-93)
  "--group-subject",
  "--rollup",
  // migrate compare and the people and cohort importers (IN-64, IN-66)
  "--counts",
  "--start",
  "--end",
  "--namespace",
  "--purpose-column",
  "--members",
  // config applied to many orgs (OP-101)
  "--orgs",
  "--org-group",
  // sandbox seed (EV-110)
  "--scenario",
]);
// journey versions and goal stats (AJ-42, AJ-55)
for (const f of ["--running", "--against", "--goal", "--window-secs", "--version"]) VALUED.add(f);
// journey templates (AJ-60)
VALUED.add("--destination");
// profile context for a prompt (MK-90, MK-96): a word after the flag is its value
for (const f of ["--max-tokens", "--topics"]) VALUED.add(f);
// events with parties (MK-63): --party role=account:<id>, repeated
VALUED.add("--party");
// risk flag keys (MK-102): --inert true|false
VALUED.add("--inert");
// aspects (PF-P29, PF-P31): the flags `aspects` reads as a value; --held, --all, --patch and the
// other switches of that command stay bare
for (const f of ["--min-profiles", "--cardinality", "--values", "--subject-kind", "--fed-by"])
  VALUED.add(f);
// funnel, retention, paths and active-people options (AJ-87, AJ-88, AJ-94, AJ-100)
// and query attribution (MK-53, AJ-98): the model, its window, the touch types, the conversion's conditions and value
for (const f of [
  "--order",
  "--match-on",
  "--step-windows",
  "--exclude",
  "--periods",
  "--return",
  "--cohort-by",
  "--within",
  "--window-days",
  "--events",
  "--model",
  "--touch",
  "--where",
  "--value-attr",
  "--campaign",
  "--code-params",
])
  VALUED.add(f);
VALUED.add("--subject-metadata-key");
// flags the later commands read with str(): a word after them is their value, not a positional
for (const f of [
  "--min-cohort",
  "--week-start",
  "--url-param",
  "--attribute",
  "--id-attr",
  "--campaign-attr",
  "--lookback-days",
  "--usage",
  "--inbound",
  "--unmapped",
  "--trust-person-id",
  "--consent-basis",
  "--reads",
  "--primary",
  "--decimals",
  "--aspects",
  "--refunds-by",
  "--stream",
  "--aspects-mode",
  "--refunded-purchases",
  "--revenue-refunds-by",
  "--security-lane",
  "--external-cross-scope-merge",
  "--observed-at",
  "--purchase-events",
  "--explain-locale",
  "--explain-after",
  "--explain-limit",
  "--report",
  "--definition",
  "--dimensions",
  "--compare-from",
  "--compare-to",
  "--link",
  "--field",
  "--value",
  "--signer-title",
  "--company",
  "--subject-org",
  "--min-percentile",
  "--interest-rules",
  "--score-deltas",
  "--kinds-disabled",
  "--model-delta",
  "--model-bands",
  "--every",
  "--connector",
  "--period",
  "--case",
  "--reporting-currency",
  "--interest-attributes",
  "--cluster-cap",
  "--step",
  "--holdout",
  "--enrol-key",
  "--notice-version-not",
  "--verified",
  "--changed-since",
  "--timezone",
  "--account",
  "--export",
  "--feature",
  "--reassign-to",
  "--user",
  "--property-id",
  "--cell",
  "--event-weights",
  "--half-life",
  "--default-half-life",
  "--min-confidence",
  "--links",
  "--lookups",
  "--profiles",
  "--cap",
  "--reviewed",
])
  VALUED.add(f);
// lookalike: seed definition and exclusion (RC-102), the revenue stream (EV-51), the vector schema
// (RC-97), outcome events and the landing page of a query (RC-98); --weights stays `--weights=A=0.2`
for (const f of [
  "--percentile",
  "--exclude-source",
  "--exclude-ref",
  "--ltv-stream",
  "--schema",
  "--outcome-events",
  "--landing-item",
  "--landing-category",
  "--landing-owner",
])
  VALUED.add(f);
// events delete by order, source key, attribute or id list, and refunds by order (EV-102, EV-103, EV-105)
for (const f of [
  "--order-id",
  "--refund-id",
  "--occurred-at",
  "--source-id",
  "--attr",
  "--event-ids-file",
])
  VALUED.add(f);

export interface Args {
  pos: string[];
  /** Last value per flag; repeated flags are in `all`. */
  flags: Map<string, string | true>;
  all: Map<string, string[]>;
}

export function parseArgs(argv: string[]): Args {
  const a: Args = { pos: [], flags: new Map(), all: new Map() };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i] ?? "";
    if (t === "--") {
      a.pos.push(...argv.slice(i + 1));
      break;
    }
    if (!t.startsWith("-") || t === "-") {
      a.pos.push(t);
      continue;
    }
    const eq = t.indexOf("=");
    const k = eq > 0 ? t.slice(0, eq) : t;
    let v: string | true = true;
    if (eq > 0) v = t.slice(eq + 1);
    // `--test` alone is the test-mode switch; `--test true` is a value (warehouse-connections create)
    else if (k === "--test" && /^(true|false)$/.test(argv[i + 1] ?? "")) {
      v = argv[++i] as string;
    }
    // MK-98: `--explain display` (the evidence stays a bare switch, so the word is read only here)
    else if (k === "--explain" && argv[i + 1] === "display") {
      v = "display";
      i++;
    }
    // `apply <file> --org-group <id> --plan`: --plan alone prints the plans (a saved plan names a file)
    else if (k === "--plan" && (argv[i + 1] === undefined || argv[i + 1]?.startsWith("-")))
      v = true;
    // `config fmt --check` is a switch; `generate --check <dir>` takes a value
    // `audience-destinations detach --remove` is a switch; `traits --remove <name>` takes a value
    else if (
      // `computed-trait-sets install --merge true`; everywhere else --merge is a switch
      (VALUED.has(k) ||
        (k === "--merge" && /^(computed-trait-sets|trait-sets)$/.test(a.pos[0] ?? "")) ||
        // `identity review <subject> --merge 7` names the merge; `identity rekey --merge` is a switch
        (k === "--merge" && a.pos[0] === "identity" && a.pos[1] === "review")) &&
      !(k === "--check" && /^(config|export|pull)$/.test(a.pos[0] ?? "")) &&
      !(k === "--remove" && /^(audience-destinations?|bindings)$/.test(a.pos[0] ?? "")) &&
      // `generate --api` alone reads the tracking plan from the API (EV-64); `--api <url>` stays the API host
      !(k === "--api" && a.pos[0] === "generate" && (argv[i + 1] ?? "-").startsWith("-")) &&
      // `mappings coverage --values` is a switch; `aspects ... --values a,b` takes a list (PF-P29)
      !(k === "--values" && a.pos[0] === "mappings") &&
      // `catalogs availability --available` is a switch (MK-73); `catalog-items list --available true` filters
      !(k === "--available" && a.pos[1] === "availability") &&
      // `recommend batch --dedupe` is a switch (RC-48); `audience export --dedupe email` takes a value
      !(k === "--dedupe" && a.pos[0] === "recommend") &&
      // `--version` alone prints the CLI version; `journeys ... --version 3` (AJ-42) takes a value
      !(k === "--version" && (argv[i + 1] ?? "-").startsWith("-"))
    ) {
      const n = argv[i + 1];
      if (n === undefined || /^--[a-z][\w-]*$/.test(n)) throw usage(`${k} needs a value`);
      v = n;
      i++;
    }
    a.flags.set(k, v);
    if (typeof v === "string") a.all.set(k, [...(a.all.get(k) ?? []), v]);
  }
  return a;
}

export const str = (a: Args, k: string): string | undefined => {
  const v = a.flags.get(k);
  return typeof v === "string" ? v : undefined;
};
export const has = (a: Args, ...k: string[]) => k.some((x) => a.flags.has(x));
export function need(a: Args, i: number, what: string): string {
  const v = a.pos[i];
  if (!v) throw usage(what);
  return v;
}

/** The management API base every command uses: `--api` may be given with or without `/api/v1`. */
export const apiBase = (url: string): string => url.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
