import { aliasesOf, expandAlias } from "./aliases.ts";
import { kindsHelp } from "./apply/command.ts";
import { type Args, CliError, EXIT, has, parseArgs } from "./args.ts";
import type { Command } from "./command.ts";
import { ASPECTS_HELP } from "./commands/aspects.ts";
import type { Env, IO } from "./commands/env.ts";
import { COMMAND_LIST } from "./commands/index.generated.ts";
import { LOOKALIKE_HELP } from "./commands/lookalike.ts";
import { LARGE_HELP } from "./commands/query-large.ts";
import { type Ctx, configDir, osSecrets, readConfig, resolveCtx, type Secrets } from "./ctx.ts";
import { EXAMPLES, examplesText, resourceExamples } from "./examples.ts";
import { FLAGS_HELP } from "./flags.ts";
import { client, type Fetch } from "./http.ts";
import { COMMANDS, sinceLine, updateNotice, VERSION } from "./meta.ts";
import { withOidcToken } from "./oidc.ts";
import { isDryRun, outputMode, render, renderDryRun } from "./output.ts";
import { findResource, RESOURCES, runResource } from "./resources.ts";

export type { IO };

/**
 * Commands by the word that selects them. Each is one file in commands/ exporting `command`
 * (commands/index.generated.ts, written by scripts/gen-index.mjs); nothing is registered here.
 */
const BY_NAME = new Map<string, Command[]>();
// several files may share a word (`properties origins`, `properties app-clients`): each says which
// arguments it takes in `when`, and the first that does runs
for (const c of COMMAND_LIST) {
  for (const n of c.names) BY_NAME.set(n, [...(BY_NAME.get(n) ?? []), c]);
}

/** Per-command help, printed by `bivrotha <command> --help` (CLI-16). The README reference is generated from this. */
export const COMMAND_HELP: Record<string, string> = {
  // help a command file declares itself; the built-in texts below win on the same topic
  ...Object.assign({}, ...COMMAND_LIST.map((c) => c.help ?? {})),
  login: `bivrotha login [--profile p] [--api url] [--org id] [--token t | --with-token] [--no-device]
  Device-code login when the server offers it, else paste a personal access token.
  The token goes to the OS keychain (macOS keychain, libsecret) or, on Windows, to %APPDATA%\\bivrotha\\credentials.dpapi.json
  encrypted with DPAPI for your user. Without any of them: ~/.config/bivrotha/credentials.json (0600), unencrypted.
  CI: skip login and set BIVROTHA_TOKEN, or pass --token.
bivrotha login --oidc --org <id> [--audience bivrotha] [--id-token-file f] [--print-token]
  Tokenless CI: exchange the job's OpenID identity token for a short-lived token of the service account
  the org trusts it as (bivrotha service-accounts federations). The token is read from --id-token-file,
  BIVROTHA_OIDC_TOKEN or, in a job that may request one, the runner (GitHub Actions: permissions:
  id-token: write). It is kept like a login (it expires within the hour); --print-token prints it
  instead of saving it. BIVROTHA_OIDC=1 does the same for any command, in memory for that run only.`,
  logout:
    "bivrotha logout [--profile p] [--forget]   remove the stored token (--forget also drops the profile)",
  whoami:
    "bivrotha whoami   profile, API and edge URLs, org, property, environment, where the token is stored (tokenStore), the config directory, and the orgs the token can see",
  use: "bivrotha use org|property|profile <id>   set the context of the current profile\nbivrotha use key <bvk_secret> [--property id]   store the edge secret for a property in the keychain",
  env: "bivrotha env list | set <name> <propertyId> | rm <name>   name environments, then use --env <name> on any command",
  init: "bivrotha init [--property id] [--env dev] [--no-install]\n  Detect the framework, create a property and a key, write the env file, install the SDK, write a snippet, send a test event.",
  doctor: `bivrotha doctor [--timeout 15] [--url <pageUrl>]... [--project <dir>] [--only account|page|project] [--strict] [--json] [--format github]
  Account: token, org, property, domain verification, edge key, clock skew, a test event round trip and the profile read back.
  --url (repeatable) fetches a live page: its Content-Security-Policy against the edge (or the proxy the page names)
    and the SDK script host, the SDK version and SRI hash against that version's manifest, a preflight
    from the page's origin, and a scan of the HTML and same-origin scripts for a bvk_ secret key.
  --project checks a repository: @bivrotha/* versions agree across workspaces, one installed copy of each,
    the variables the framework reads are set, and bivrotha.yaml matches the live workspace.
  --only limits the run to the named groups. Exit 1 on any failure.
  --strict also turns open readiness steps into failures (exit 1); without it they only warn.
  --json: {schemaVersion, ok, checks} (bivrotha schema-of doctor). --format github: one ::error or
  ::warning annotation per failed or warned check.`,
  events: `bivrotha events send <name> [--data '{...}'] [--subject s] [--group groupId] [--purpose analytics ...] [--actor-kind person|staff|system|automation|agent [--actor-id id] [--actor-on-behalf-of who]] [--seq n] [--dry-run] [--wait [--timeout-ms n]]   --wait holds for the settled fate (200, or 202 when the time runs out)
bivrotha events tail [--name e] [--subject s] [--status quarantined] [--follow id]   live, Ctrl-C to stop
bivrotha events list [--status s] [--name e] [--subject s] [--reason schema:] [--source key|-] [--from iso] [--to iso] [--limit n] [--cursor c] [--all] [--ndjson]
bivrotha events get <eventId> [<eventId>...] [--file ids.txt]   the fate: source, lane, purposes kept and dropped, warnings, times (several ids: one bulk call per 1000)
bivrotha events held [--state quarantined|failed] [--reason r] [--name e] [--source s] [--from t] [--to t] [--all] [--counts]
bivrotha events replay <eventId...> | --ids a,b | [--state s] [--reason r] [--name e] [--source s] [--from t] [--to t] | --all [--dry-run] [--include-bot]
bivrotha events discard <eventId...> | --ids a,b | [--state s] [--reason r] [--name e] ... [--dry-run]
bivrotha events import <file.ndjson|.json> [--limit 100] [--purpose p] [--atomic]   short form: {"event","properties","subject"}; --atomic: all or nothing per request; a file with "defaults" sends them once, its events as written
bivrotha events import <file> --backfill [--from mixpanel|posthog|amplitude|segment|rudderstack] [--account-ids] [--purpose-column <name>]   a row's own purposes win over --purpose
bivrotha events delete --event-id <id> | --event-ids-file <file> | --subject <s> | --from <iso> --to <iso> | --import-id <id> | --order-id <id> | --attr k=v [--name e] [--source s] [--dry-run] [--async] [--approval=<id>] [--via-edge]   up to 10000 events a call, --async makes it a job (bivrotha jobs get <id>); a range is at most 31 days, counted first and sent with that count (--confirm=<n> to name it); --approval=<id> when the org requires a second approver (events.delete); --via-edge (or no login but a property secret) deletes through the edge by id or order
bivrotha events exclude <eventId> --from popularity,reputation | --clear   keep a stored event out of aggregates (or --subject s [--since iso --until iso] for many)
bivrotha events retract <eventId> [--replaced-by <eventId>] [--reason r] | --ids a,b,c   take events your property sent out of every report (needs the server secret); the id stays dead
bivrotha events refund <eventId> [--amount 12.30] [--currency EUR] [--reason r]
bivrotha events refunds [--event-id <id>]   status: applied, pending, rejected or expired
bivrotha events revenue --from <iso> --to <iso> [--subject s] [--stream gmv | --by stream]   gross, refunded and net per currency, and gmv, fees and takeRate when sale_made events carry them; --stream one revenue stream, --by stream all of them side by side
bivrotha events revenue streams   every revenue stream and the money fields that feed it
bivrotha events revenue --from <iso> --to <iso> --channel <slug> | --group-by channel   revenue of one sales channel, or one report per channel
bivrotha events gmv --from <iso> --to <iso> [--subject s] [--group id] [--channel slug | --group-by channel]   sales volume per currency (sales, gross, fees, shipping, cost, refunded, net), apart from revenue
bivrotha events schema-settings [<event>]   allowed changes, sensitive fields and item fields per event
bivrotha events schema-settings set --data '{"eventName":"buy","sensitive":{"email":["support"]}}'
bivrotha events schema-settings set --event listing_view --item-field title --item-field items.brand   fields that describe an item, not the person (replaces the row; use --event '*' for every event)
bivrotha events policy [set --data '{"piiMode":"redact","rules":{"*":{"sampleRate":0.5}}}']   piiMode: a new property redacts by default; a property made before keeps flag
bivrotha events policy set --aspects-mode auto|explicit|off   how the property's fields are read as aspects (an event's own --aspects wins)
bivrotha events schema-settings set --event e --aspects auto|explicit|off|inherit   how one event's fields are read as aspects (inherit: follow the property)
bivrotha events policy usage [--property <id>]   today's use of every daily budget: used, budget, held, percent
bivrotha events quarantine release [--name e] [--from iso] [--to iso] [--limit n] [--dry-run]   put events held past a budget back in the pipeline
bivrotha events sensitivity-check (--file items.json | --data '{...}') [--property id] [--locale de]   the verdict ingest would give events, catalog items and texts (clean, redact, sensitive_item, quarantine); nothing is stored
bivrotha events sensitive-terms [--list-version n]   the term list with languages, strength and scope
bivrotha events traces [--subject s] [--event id] [--request id] [--since <iso>] [--limit 100]   debugger rows
bivrotha events explain <eventId>   why the event was dropped, or applied, and what to do next
bivrotha events record --subject s --out fixtures.json [--since 7d] [--limit 100] [--no-scrub]   a test fixture`,
  profile: `bivrotha profile get <subject> [--purpose personalization] [--explain [display] [--locale es]] [--include a,b]
  [--keys interest.fashion/*,trait.plan]   globs over <section>.<key>
  [--interests-limit 1..500] [--interests-prefix a/,b/] [--min-score 0..1] [--last-events-limit 0..50]
  [--scope merged|property]   property: only what the credential's property built
bivrotha profile changes [--after cursor] [--subject s] [--kinds a,b] [--limit 100] [--legacy]   the change feed
bivrotha profile alias <anonymousId> <accountId>   join at login: profileId, merged, eventsMoved
bivrotha profile export [--updated-after iso|7d] [--audience id] [--include a,b] [--source first_party] [--limit n] [--out file.ndjson.gz]
  Every profile (or only those changed since a time, or one audience's) as ndjson; prints count and the asOf to pass next time.`,
  group: `bivrotha group list [--after cursor] [--limit 100] [--kind store] [--trait plan=pro]
  [--member account:42 [--role owner]]   filter by kind, a group trait (up to 3) or a person's groups
bivrotha group get <groupId> [--purpose analytics] [--limit 50] [--cursor c] [--include traits,aspects,members,rollup,attributed,profile,computed,interests,audiences,predictions,activity] [--wait-rollup]
  --include picks the sections (traits is the cheap read of a group of any size); --wait-rollup computes the
  roll-up inside the call (up to 2,000 members). The answer names memberCount, rollupStatus and rollupAsOf.
bivrotha group delete <groupId>
bivrotha group set <groupId> --data '{"kind":"company","traits":{},"addMembers":[{"subject":"u1"}]}'
  The reserved trait network: false (--data '{"traits":{"network":false}}') keeps every event that names the group out of the network.`,
  recommend:
    'bivrotha recommend <subject> --slot <slot> | --catalog <name> [--strategy s] [--item id] [--locale es] [--limit 10] [--context json] [--consent purposes] [--body req.json] [--scope owner] [--preferences @file.json] [--session @file.json] [--explain] [--why-not id1,id2] [--purpose p]\n  --explain and --why-not (a server key) show how the list was made and why the named items are not in it\n  --context and --consent feed the lookalike strategy (first-visit referrer, utm, landingUrl, localHour, events); with --context a visitor with no subject may leave <subject> out\nbivrotha recommend demand [--catalog shop] [--dimension taxonomy|brand|size] [--min-interested n] [--limit n] [--all]   consented interest against live items: what to stock or list\nbivrotha recommend settings get | set --data \'{"signalWeights":{"popularity":{"offer_made":10}}}\'   signal weights per consumer\nbivrotha recommend evaluate [--slot <slot>] [--config file.json] [--baseline file.json] [--days 30] [--k 10] [--wait]\n  Replays the last days of interactions for a slot configuration and for the current one (the stored\n  slot, else popular) and compares them offline. --wait polls and prints both columns (--json: the evaluation).',
  flags:
    "bivrotha flags list|get|create|update|delete ...   manage flags (property-scoped: --property or --env)\nbivrotha flags eval <subject> [--name flagKey]   resolved variants for one person\nbivrotha flags list --stale [--stale-days n]   flags nobody changed or varied in that time\nbivrotha flags history|stats <key> --property <id>   who changed what; evaluations and exposures per variant\nbivrotha flags copy <key> --property <id> --to <id> [--enable] [--overwrite] [--confirm-prod]   copy to another property",
  preferences: `bivrotha preferences get <subject>                stored preferences
bivrotha preferences history <subject> [--limit 100]  who or what set each value, newest first
bivrotha preferences set <subject> --data '{"newsletter":true}' [--source stated|inferred|network]
bivrotha preferences clear <subject> [--source stated|inferred|network|all]   stated by default
bivrotha preferences import <file.ndjson|file.csv> [--source stated] [--actor a] [--set-at-column set_at]
bivrotha preferences list|update|delete ...      the definitions (preference-definitions)`,
  audience:
    "bivrotha audience members <audienceId> [--subject s [--explain]] [--purpose p] [--limit n] [--cursor c]\nbivrotha audience history <audienceId> [--from YYYY-MM-DD --to YYYY-MM-DD | --days n]   daily size, up to 800 days",
  consent:
    'bivrotha consent get <subject>\nbivrotha consent set <subject> --purpose analytics [--purpose ...] [--deny p] [--notice v] [--region CA-QC] [--gpc|--no-gpc] [--age-band 13_15 [--guardian-ref g-77 --guardian-method email]]\nbivrotha consent revoke <subject> [--purpose p] [--erase [--scope property|org]]\nbivrotha consent import <file.ndjson|file.csv> [--dry-run] [--out rejected.ndjson] | --url <https url> [--property id] [--wait]\nbivrotha consent lookup <subject>... | --file ids.txt [--region CA-QC]\nbivrotha consent proof <subject> [--property id] [--out proof.json] [--verify [--keys url|file]]\nbivrotha consent tombstone get <subject>\nbivrotha consent tombstone lift <subject> --reason <text>\nbivrotha consent sensitive-terms [--list-version n]\nbivrotha consent sensitive-terms check [--event name] [--locale de] --data \'{"title":"Kids bike"}\'',
  query: `bivrotha query series <event> [--grain hour|day] [--from 7d] [--to now] [--by dim]
bivrotha query funnel signup,activate,purchase [--window 86400] [--step-windows 3600,,600] [--order sequence|strict|any] [--exclude ev,..] [--match-on attr.key] [--interval day|week|month] [--count-by person|subject|session|group] [--from 30d] [--by dim]   up to 10 steps, 366 days
bivrotha query retention [--from 2026-12-01] [--limit cohorts] [--periods n] [--start ev] [--return ev] [--grain day|week|month] [--mode on|on_or_after] [--cohort-by first_seen|first_start_event] [--by dim]
bivrotha query paths <event> [--prev] [--steps 1..10] [--limit n] [--exclude page_view,..] [--label attr.key] [--within seconds] [--graph] [--by dim]
bivrotha query active [--events a,b] [--from 28d] [--window-days 28|30]   daily, weekly and monthly active people, stickiness
bivrotha query breakdown [<event>] --by country|attr.plan|flag.key [--measure count|uniques|per_person|sum:revenue|avg:attr.x|min:|max:|median:|p90:|p99:|distinct:attr.x]
bivrotha query content [<click event>] [--key post_id] [--conversion purchase] [--segments id,..]
bivrotha query json '{"kind":"funnel","steps":["signup","purchase"],"by":"utm_source"}' | --file q.json
${LARGE_HELP}
  Scope, on every subcommand: --property id[,id] (repeatable), --group id (events that name that group;
  --by group splits by group), --audience id, --source any|live|backfill (whether imported history counts),
  --filter dim:op:value (repeatable; op eq|neq|in|contains|gt|lt, or dim:exists).
  Output: --output table|json|csv|yaml. Times: ISO 8601 or relative (90m, 24h, 7d).
  Prints "data up to <time>" on stderr: how fresh the answer is.`,
  plan: `bivrotha plan <config.yaml> [--env <name>] [--var k=v]... [--prune] [--on-drift overwrite|adopt|fail]
           [--detailed-exitcode] [--json] [--format github] [--markdown <file>] [--target kind[/name]]...
           [--target-file <path>] [--allow-outside] [--out plan.json]
           [--on-drift adopt --write] [--org-group <parentOrgId> | --orgs <id,id>]
  Diff the config against the live workspace; exit 2 on changes with --detailed-exitcode.
  Checks the file first like \`bivrotha config validate\` (exit 5 on problems).
  --json carries schemaVersion (bivrotha schema-of plan); --format github prints one annotation per change
  on the line where the item is written, and one error per problem of an invalid file.
  --property <id|name> limits the plan (and \`apply\`) to that property's resources; org-wide kinds are left out.
  Only an explicit flag scopes; the profile's default property does not.
  --target limits the plan to one kind or resource; --target-file to the items of one included file;
  --out saves it for \`apply --plan\`. \`include:\` splits the config over files.
  --org-group <parentOrgId> or --orgs <id,id> runs it once per org (the children of an org group, or the
  orgs named), each with its own plan, drift check and approval; \`orgs: {<id or name>: {variables}}\` in the
  file gives one org its variables.
  --on-drift adopt --write puts the live value of every field edited outside config into the file it
  came from (comments and layout kept) and plans again from it.
  Secrets only by reference: \${env:NAME}, \${file:./path}, \${vault:kv/data/path#field}. Variables: \${var:name}.
  JSON Schema for editors: https://bivrotha.com/schemas/config.v1.json
Resource kinds:
${kindsHelp()}`,
  apply: `bivrotha apply <config.yaml> (plan flags) [--plan plan.json] [--yes] [--no-lock] [--confirm-env prod] [--source <label>] [--purge-preferences]
           [--atomic] [--resume <planDigest>] [--rotate-due --secrets-out <file|->]
           [--org-group <parentOrgId> | --orgs <id,id>]
  Apply the diff (idempotent); asks first unless --yes; records state for drift. Exit 7: approval needed.
  A preference key that still has stored values (or whose change would orphan some) fails with the API's 409
  instead of deleting customer data; --purge-preferences sends purge=1 and removes or trims them.
  Writes in a fixed order (what others refer to first; deletes in the reverse order). It is not transactional:
  when a change fails, the ones before it stay applied and are recorded in state; the report names what was
  applied, what failed and what was not tried, and the command that continues: \`apply <file> --resume <digest>\`
  (a plain re-run does the same; an approval of the whole plan still covers the rest). Exit 1.
  --rotate-due rotates the keys older than their rotateEveryDays (the plan says "rotation due") and appends
  NAME=secret to --secrets-out (a file, mode 0600; - is stdout); secrets never reach the log or state.
  --atomic sends every change as one all-or-nothing batch; kinds that need several calls cannot take part
  (\`--atomic: cannot include <kinds>\`, nothing is written).
  With --org-group or --orgs, a bare --plan prints one plan per org and applies nothing; a real apply runs
  org by org, goes on after a failing org, exits with the first failure and records the outcomes on the parent.
  --on-drift (overwrite|adopt|fail) defaults to overwrite in a terminal and to fail without one: a resource
  edited outside config stops the apply and is named.`,
  drift: `bivrotha drift [<config.yaml>] [--env <name>] [--exit-code] [--json]
  Managed resources edited outside the config file since the last apply: those the server marked
  (GET /api/v1/config/drift: dashboard edits and writes by a token that is not the applier). With a file, also
  those whose live value no longer matches what the last apply wrote. --exit-code exits 2 when there are any.`,
  approval: `bivrotha approval request <config.yaml> (plan flags) [--comment <text>]   ask a second person to approve this plan
bivrotha approval request --kind <kind> --name <name> [--comment <text>]   ask for one resource (after a write answered 409 approval_required)
bivrotha approval approve|reject <id> [--comment <text>]`,
  experiments: FLAGS_HELP.replaceAll("net ", "bivrotha "),
  export: `bivrotha export [--out bivrotha.yaml] [--kinds properties,sources,...] [--format yaml|json]
bivrotha export --split <dir> [--out bivrotha.yaml] [--kinds ...]   one <kind>.yaml per kind and schemas/<event>.schema.json per schema, plus a root file that includes them
  Write the live account as config as code. Secrets become \${env:...} references. \`pull\` is an alias.
  \`--kinds flags --out flags.yaml\` is a partial export.
  --property <id|name> writes only that property's resources (org-wide kinds are left out).
  --check writes nothing: exit 2 when the file (or the --split directory) differs from the live account, 0 when
  it matches; the first line (the export time) is ignored. With --json it lists the files that differ.`,
  promote: `bivrotha promote <fromEnv> <toEnv> [--kinds eventPolicy,flags,...] [--dry-run] [--yes] [--confirm-env prod]
           [--json] [--markdown <file>] [--detailed-exitcode]
  Copy the property-scoped config (eventPolicy, sdkConfig, consent, flags) of one environment's property
  to another's: the field-level diff \`plan\` shows, then a prompt. Creates and updates, never deletes.
  Environment-specific fields (the sdkConfig endpoint) are kept as the target has them. Kinds that are
  org-wide (schemas, audiences, journeys...) are shared by every property: nothing to copy.
  A prod target needs --confirm-env prod. Exit 2 on changes with --detailed-exitcode.
bivrotha promote --from <property> --to <property> [--only flags,sdkConfig,eventPolicy,consent,network]
           [--dry-run] [--yes] [--confirm-env prod] [--request-approval] [--json]
  The server's plan for setting one property's settings down on another (property ids or names): the changes
  and a planDigest, the value a config approval is bound to. Creates and updates only; the target keeps its
  own SDK config endpoint. Sensitive kinds (consent, networkControls) need an approval for the digest:
  --request-approval files one, an approver approves it, run again. Without --yes it asks first.`,
  generate: `bivrotha generate (<schema-dir> | --live | --registry <url>) --out <dir|file>
           [--format ts|ts-augment|zod|swift|kotlin|python|go|dart|json-schema|proto]
           [--register[=@bivrotha/sdk,@bivrotha/node,@bivrotha/react-native] | --no-register] [--validators] [--watch]
  The one generator for the tracking plan. --live reads the registry with your login (org, --property / --env).
  ts-augment (or --format ts --augment) writes bivrotha-events.d.ts: the Events type and a
  \`declare module\` block per --register package, so track() is typed with no type parameter.
  --validators also writes events.validators.ts (JSON Schemas for the SDK's validate: "warn").
  --biome <file.grit> also (or alone) writes the plan as a Biome 2 lint plugin that reports track() calls
  with an event name that is not in the plan (@bivrotha/eslint-plugin has the other rules); --call
  adds wrapper names.
bivrotha generate (<schema-dir> | --live) --check <src-dir> [--call analytics.track,trackEvent]
  Exit 1 when code tracks an event that has no schema (--format github: an ::error annotation on the line). --call (or codegen.calls in ./bivrotha.yaml)
  names your wrapper functions; prints how many call sites were checked and fails when there are none.
bivrotha generate flags (--live | <config.yaml>) --out <dir> [--register[=pkgs] | --no-register]
  flags.ts: the FlagKey union and each flag's variant and value types, typing flag() and flagValue().`,
  schema: `bivrotha schema validate <schema-dir> [--format github]
bivrotha schema import <plan.json> --out <dir>   Segment/RudderStack tracking plan -> *.schema.json + unmapped report
bivrotha schema compat <old-dir> <new-dir> [--format github]   exit 1 if a change needs a bigger version bump than declared
  --format github prints GitHub Actions annotations (::error file=..,line=..::message) instead of text.
bivrotha schema review <base-dir> <head-dir> [--src <dir>] [--org <id>] [--format markdown|json]
  The pull request comment: events and fields added, removed and changed with the compatibility
  verdict and the version bump a breaking change needs, the call sites of each changed event under
  --src (--call adds wrapper names), and, with a token and org, the audiences, journeys, destinations,
  computed traits, transformations, flags and experiments that read a removed or retyped field
  (POST /schemas/impact). Exit 1 on a breaking change without the major bump (the compat rule).
bivrotha schema-of plan|doctor|validate           the JSON Schema of the --json output of plan, doctor and config validate`,
  import: `bivrotha import segment <export.json> [--out config.json] [--map slug=catalogId]   Segment or RudderStack workspace -> config (dry-run report)
bivrotha import rudderstack|amplitude|mixpanel|posthog|ga4 <file> --out <schema-dir>   event lists -> schemas`,
  dev: `bivrotha dev [--port 8787] [--schemas dir] [--strict] [--fixtures dev.yaml] [--config bivrotha.yaml]
             [--record out.ndjson] [--record-fixtures dev.yaml] [--json]
  A local edge on 127.0.0.1 that answers every route the SDKs call. No network, no test property.
  Ingest: validates envelopes and schemas, prints events, serves receipts.
  Reads: sdk-config, flags, profiles, features, preferences, recommendations, lookalike, consent and
    groups come from the fixtures file (default: dev.yaml or dev.json here) and this session's calls.
  --config (default: bivrotha.yaml here) supplies its flags, sdkConfig and schemas under the fixtures.
  --record appends every received event as one JSON line; --record-fixtures writes the session's
    traits, preferences, consent and groups as a fixtures file on Ctrl-C.`,
  webhooks: `bivrotha webhooks list|get|create|update|delete|test|deliveries ...   the org's endpoints (resource webhook-endpoints)
bivrotha webhooks event-names --names current|legacy   switch the audience event names of every endpoint
bivrotha webhooks listen [--port 8788] [--forward-to http://localhost:3000/hook] [--secret s]
bivrotha webhooks verify --secret s --signature 't=..,v1=..' --file body.json [--tolerance 300]
bivrotha webhooks sign --secret s --file body.json
bivrotha webhooks trigger <url> --secret s [--event name] [--data '{...}']
  Secret may come from BIVROTHA_WEBHOOK_SECRET.`,
  lookalike: LOOKALIKE_HELP,
  aspects: ASPECTS_HELP,
  completion: "bivrotha completion bash|zsh|fish|powershell",
  api: `bivrotha api GET|POST|PUT|PATCH|DELETE /path[?query] [--data '{...}' | --file f.json|yaml]
  Any management API call (the dashboard's "Copy as CLI" uses this). Org comes from your profile.`,
};

/** Commands that describe themselves with `summary` (those not in the hand-written groups of HELP). */
function moreCommands(): string {
  const rows = COMMAND_LIST.filter((c) => c.summary).map(
    (c) => `  ${(c.names[0] ?? "").padEnd(14)} ${c.summary}`,
  );
  return rows.length ? `More commands\n${rows.join("\n")}\n\n` : "";
}

export const HELP = `bivrotha ${VERSION} - Bivrotha developer CLI (alias: bv; \`net\` is deprecated)

Auth and context
  login, logout, whoami, auth token, use org|property|profile|key, env list|set|rm
Start
  init, doctor, dev
Data
  events send|tail|get|replay|import|delete|exclude|refund|refunds|revenue|policy|schema-settings|traces|explain|record,
  profile get|changes|alias, group list|get|set|delete, recommend [settings get|set], flags eval, audience members,
  requests get|list, audit list|tail|export,
  lookalike query|score|budget|config|index|seeds|backtest, aspects list|search|show|relations|override,
  consent get|set|revoke, preferences get|history|set|clear,
  query series|funnel|retention|paths|active|breakdown|content|json
Resources (list|get|create|update|delete, plus actions)
  ${RESOURCES.map((r) => r.name).join(", ")}
  schemas vocabulary install [version] [--merge] [--property id], keys rotate|revoke <id>, tokens revoke <id>, properties verify <id>, destinations test <id> [--subject s], destinations resume <id>,
  journeys run <id>, models run <id>, experiments start|stop|results <id>, catalog-feeds run <id>
Config as code
  plan, apply, drift, config validate|fmt, export (pull), promote, generate, schema validate|import|compat|review, import <vendor>
Tools
  api <METHOD> /path, webhooks listen|verify|sign|trigger, completion bash|zsh|fish|powershell, alias list|set|rm, version

Global flags
  --json, --output table|json|yaml|csv, --quiet, --no-color, --dry-run, --profile p, --env name,
  --org id, --property id, --token t, --api url, --edge url, --help, --version
  Lists: --all (every page, following nextCursor), --sort, --limit, --cursor, --search

Environment (shared with the MCP server and SDKs)
  BIVROTHA_TOKEN, BIVROTHA_API_URL, BIVROTHA_EDGE_URL, BIVROTHA_ORG, BIVROTHA_PROPERTY_ID,
  BIVROTHA_API_KEY, BIVROTHA_PROFILE, BIVROTHA_ENV, BIVROTHA_CONFIG_DIR. NET_* still work for one release.

Exit codes
  0 ok, 1 error, 2 usage (or changes with plan --detailed-exitcode), 3 auth, 4 not found,
  5 invalid request, 6 service unavailable, 7 approval needed

${moreCommands()}Run \`bivrotha <command> --help\` for details.`;

/** The Examples block of a topic: its own lines, or the generic ones of a resource; nothing when the help text already has some. */
function examplesBlock(topic: string, text: string): string {
  if (/^\s*Examples?:/m.test(text)) return "";
  const r = findResource(topic);
  return examplesText(EXAMPLES[topic] ?? (r ? resourceExamples(r) : []));
}

export interface Deps {
  env?: Record<string, string | undefined>;
  fetch?: Fetch;
  secrets?: Secrets;
  dir?: string;
  tty?: boolean;
  stdin?: string;
}

async function dispatch(e: Env): Promise<unknown> {
  const a = e.args;
  const cmd = a.pos[0] ?? "";
  const c = BY_NAME.get(cmd)?.find((x) => x.when?.(a) ?? true);
  if (c) return c.run(e, COMMAND_LIST);
  const r = findResource(cmd);
  if (r) return runResource(client(e.ctx(), e.fetch), r, a, e.io.out);
  throw new CliError(`unknown command: ${a.pos.join(" ")}\n\n${HELP}`, EXIT.USAGE);
}

export async function run(argv0: string[], io: IO, deps: Deps = {}): Promise<number> {
  let a: Args;
  let argv = argv0;
  try {
    // an alias (built-in, or the user's in config.json) stands for the words of its command
    try {
      const user = aliasesOf(readConfig(deps.dir ?? configDir(deps.env ?? process.env)));
      argv = expandAlias(argv0, user, (n) => BY_NAME.has(n) || n === "help" || !!findResource(n));
    } catch {
      // an unreadable config.json is reported where the config is needed, not here
    }
    a = parseArgs(argv);
  } catch (err) {
    io.err(`${err instanceof Error ? err.message : err}\n`);
    return EXIT.USAGE;
  }
  const cmd = a.pos[0];
  if (has(a, "--version", "-v") && !cmd) {
    io.out(`${VERSION}\n`);
    return EXIT.OK;
  }
  if (
    !cmd ||
    cmd === "help" ||
    (has(a, "--help", "-h") && !COMMAND_HELP[cmd] && !findResource(cmd))
  ) {
    const topic = cmd === "help" ? a.pos[1] : undefined;
    const text = topic && COMMAND_HELP[topic];
    io.out(
      `${text ? [text, examplesBlock(topic, text), sinceLine(topic)].filter(Boolean).join("\n") : HELP}\n`,
    );
    return EXIT.OK;
  }
  if (has(a, "--help", "-h")) {
    const r = findResource(cmd);
    const extra = r
      ? `bivrotha ${r.name} ${[...new Set([...r.verbs, ...Object.keys(r.actions ?? {}), ...Object.keys(r.custom ?? {})])].join("|")} [id] [--data '{...}' | --file f.json|yaml]${r.property ? "  (property-scoped: --property or --env)" : ""}${r.note ? `\n  ${r.note}` : ""}${Object.entries(
          r.why ?? {},
        )
          .map(([v, w]) => `\n  no ${v}: ${w}`)
          .join("")}`
      : "";
    io.out(
      `${[COMMAND_HELP[cmd], extra, examplesBlock(cmd, `${COMMAND_HELP[cmd] ?? ""}${extra}`), sinceLine(cmd)].filter(Boolean).join("\n")}\n`,
    );
    return EXIT.OK;
  }
  const baseEnv = deps.env ?? process.env;
  const dir = deps.dir ?? configDir(baseEnv);
  const quiet = has(a, "--quiet", "-q");
  const out: IO = { ...io, err: (s) => (quiet && !s.startsWith("error") ? undefined : io.err(s)) };
  const fetcher: Fetch = deps.fetch ?? ((...x: Parameters<Fetch>) => fetch(...x));
  // BIVROTHA_OIDC=1: sign in with the CI job's identity token for this run (DX-64)
  let env = baseEnv;
  try {
    env = await withOidcToken(a, baseEnv, () => readConfig(dir), fetcher, out);
  } catch (err) {
    io.err(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    return err instanceof CliError ? err.code : EXIT.ERROR;
  }
  let cached: Ctx | undefined;
  let secrets: Secrets | undefined;
  const sec = () => (secrets ??= deps.secrets ?? osSecrets(dir));
  // Lazy: keychain tools are only probed when a command actually needs a secret.
  const lazy: Secrets = {
    get kind() {
      return sec().kind;
    },
    get: (k) => sec().get(k),
    set: (k, v) => sec().set(k, v),
    delete: (k) => sec().delete(k),
  };
  const e: Env = {
    io: out,
    args: a,
    env,
    dir,
    fetch: fetcher,
    secrets: lazy,
    tty: deps.tty ?? !!process.stdout.isTTY,
    stdin: deps.stdin,
    ctx() {
      if (cached) return cached;
      cached = resolveCtx(a, env, readConfig(dir), lazy);
      for (const w of cached.warnings) out.err(`warning: ${w}\n`);
      cached.warnings.length = 0;
      return cached;
    },
    baseCtx: resolveCtx(parseArgs([]), {}, { profiles: {} }),
  };
  const notice =
    e.tty && cmd !== "completion" && !quiet
      ? updateNotice(dir, env, e.fetch).catch(() => undefined)
      : undefined;
  let code: number;
  try {
    const res = await dispatch(e);
    if (typeof res === "number") code = res;
    else {
      if (res !== undefined && !quiet) {
        const mode = outputMode(a);
        io.out(mode === "table" && isDryRun(res) ? renderDryRun(res) : render(res, mode));
      }
      code = EXIT.OK;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg) io.err(`error: ${msg}\n`);
    code = err instanceof CliError ? err.code : EXIT.ERROR;
  }
  const n = await notice;
  if (n) io.err(`\n${n}\n`);
  return code;
}

export { COMMANDS };
