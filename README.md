# @bivrotha/cli

`bivrotha` (alias `bv`) manages a Bivrotha account from the terminal and from CI: sign in, create a
property and send the first event, check an integration end to end, look up profiles, query
analytics, manage every resource, and keep configuration in git (`plan`, `apply`, `export`).

```
npm install -g @bivrotha/cli
bivrotha login
bivrotha init          # in your app's directory: property, key, env file, SDK, snippet, test event
bivrotha sdks          # which SDKs are published, and the install command that works today (no login)
bivrotha docs <query>  # search the docs, package READMEs and API operations; prints each hit with its Markdown url (no login)
bivrotha feedback docs <page> -m "what is wrong"   # report a problem with a docs page or package (no login, no GitHub account)
bivrotha doctor        # token, org, property, domain, key, clock, event round trip, profile read, deprecations, known issues
```

`net`, the 0.1 binary name, still works and prints a deprecation warning (`BV-DEP-0008`). It is removed in 0.6.0, not before 2027-03-17; use `bivrotha` or `bv`.

## One file for the whole account

```yaml
# bivrotha.yaml
# yaml-language-server: $schema=https://bivrotha.com/schemas/config.v1.json
flags:
  - name: checkout_v2
    property: shop.example.com
    enabled: true
    default_variant: control
connectors:
  - connector: stripe
    sourceKey: acct_123
    property: shop.example.com
    secret: ${env:STRIPE_WEBHOOK_SECRET} # secrets only by reference
```

```
export BIVROTHA_API_URL=https://app.bivrotha.com BIVROTHA_TOKEN=... BIVROTHA_ORG=...
bivrotha plan bivrotha.yaml [--env prod] [--var k=v] [--detailed-exitcode] [--target kind/name] [--out plan.json]
bivrotha apply bivrotha.yaml --yes [--prune] [--on-drift overwrite|adopt|fail] [--atomic] [--resume <digest>] [--rotate-due --secrets-out <file|->]
bivrotha drift [bivrotha.yaml] [--exit-code]  # resources edited outside the file; exit 2 with --exit-code
bivrotha approval request bivrotha.yaml        # when the org requires a second approver
bivrotha approval approve <id>
```

<!-- facts:config-kinds:start -->
92 config kinds: `include`, `defaults`, `codegen`, `properties`, `propertyOrigins`, `propertyAppClients`, `propertyWriteProof`, `org`, `sources`, `destinations`, `webhooks`, `audiences`, `vocabulary`, `schemas`, `transformations`, `flags`, `experiments`, `journeys`, `journeySettings`, `analyticsSettings`, `predictions`, `connectors`, `connectorInbound`, `catalog`, `recommendationSlots`, `catalogFeeds`, `catalogCategoryMap`, `catalogSynonyms`, `monitors`, `alertChannels`, `reports`, `dashboards`, `lookalike`, `lookalikeSeeds`, `identityRules`, `identityPropertyRules`, `lookalikeUrlMap`, `memberPolicy`, `rightsPolicy`, `preferenceCentre`, `warehouseConnections`, `warehouseModels`, `computedTraitSets`, `computedTraits`, `scores`, `warehouseExports`, `groupBenchmarks`, `attributionTouchTypes`, `attributionCodes`, `attributionSettings`, `campaignLinks`, `consentGroups`, `consent`, `consentKeys`, `consentCategoryMap`, `consentScope`, `retention`, `storeRetention`, `sdkConfig`, `conversions`, `eventPolicy`, `schemaSettings`, `recommend_settings`, `profileStateRules`, `catalog_triggers`, `profileFixtures`, `roles`, `users`, `serviceAccounts`, `teams`, `mappingValues`, `preferenceDefinitions`, `preferenceTopics`, `handoff`, `hostnames`, `mappings`, `keys`, `identityKinds`, `networkControls`, `profilePanel`, `customAspects`, `aspectMappings`, `aspectOverrides`, `milestones`, `explainTemplates`, `profileChanges`, `interestSettings`, `eventUnits`, `analyticsDimensions`, `riskFlagKeys`, `logDrains`, `propertyGroups`.
<!-- facts:config-kinds:end -->

Environments overlay with `environments.<env>` or a sibling file `bivrotha.<env>.yaml`. Each apply records what it wrote, so the next plan flags dashboard edits as drift, and the server marks them as they happen (`bivrotha drift`). Without a terminal `apply` defaults to `--on-drift fail`. When an apply fails partway, what was applied stays applied and is recorded; the report ends with the `--resume` command that continues it. The JSON Schema ships in this package at `schema/config.v1.json`. Exit codes: 0 ok, 1 error, 2 changes, 7 approval needed. GitHub Action: `bivrotha-dev/bivrotha-action@v1`.

Docs: https://bivrotha.com/docs

## Contents

- [Authentication and context](#authentication-and-context)
- [Getting started: init, doctor, dev](#getting-started)
- [Events](#events)
- [Lookups: profiles, recommendations, flags, audiences, consent](#lookups)
- [Analytics](#analytics)
- [Resources](#resources)
- [Aliases and shorthands](#aliases-and-shorthands)
- [Config as code](#config-as-code)
- [Typed tracking code](#typed-tracking-code)
- [Importing tracking plans](#importing-tracking-plans)
- [Webhooks](#webhooks)
- [Output, scripting and exit codes](#output-scripting-and-exit-codes)
- [Environment variables](#environment-variables)
- [Shell completion and updates](#shell-completion-and-updates)

## Authentication and context

```
bivrotha login [--profile work] [--api https://app.bivrotha.com] [--org <id>]
bivrotha login --token bvpat_...           # non-interactive
echo "$TOKEN" | bivrotha login --with-token
bivrotha whoami
bivrotha logout [--forget]
bivrotha auth token [--profile work] [--json]   # print the stored token, for scripts and other tools
```

`login` uses the device-code flow when the server offers it (a code to confirm in the browser);
otherwise it opens the token page and asks you to paste a personal access token. The token is
checked with `GET /orgs` before anything is saved.

`auth token` prints the token the current invocation resolves (flags, then `BIVROTHA_TOKEN`, then
the profile's keychain entry) on stdout and nothing else; `--json` prints `{apiUrl, org, token}`.
Other tools reuse the login this way without a token store of their own (`bivrotha-events` of
`@bivrotha/sdk` does). It exits 3 when there is no login.

Tokens are stored in the OS keychain: the macOS keychain (`security`) or the Secret Service on
Linux (`secret-tool`). On Windows they are encrypted with DPAPI for your user (through
`powershell.exe`, no extra install) in `%APPDATA%\bivrotha\credentials.dpapi.json`; a plain
`credentials.json` left by an older version is encrypted and deleted on the first run. Without any of
these, they go to `~/.config/bivrotha/credentials.json`, mode 0600, unencrypted.
Profiles (API URL, edge URL, org, property, environments) live in `~/.config/bivrotha/config.json`
(`%APPDATA%\bivrotha\config.json` on Windows) and never contain a secret. An existing
`~/.config/bivrotha` is moved to `%APPDATA%\bivrotha` once on Windows, so profiles survive.
`bivrotha whoami` shows where the token is kept (`tokenStore`: `macOS keychain`, `libsecret`,
`Windows DPAPI (...)`, `file ...` or `environment (BIVROTHA_TOKEN)`) and the `configDir`;
`bivrotha doctor` warns when the token sits in a plain file.

Contexts and profiles:

```
bivrotha use org <orgId>
bivrotha use property <propertyId>
bivrotha use key bvk_...                 # edge secret for the current property, kept in the keychain
bivrotha use profile <name>
bivrotha --profile staging whoami        # one-off
```

Environments map a name to a property, so any command takes `--env`:

```
bivrotha env set dev   <devPropertyId>
bivrotha env set prod  <prodPropertyId>
bivrotha env list
bivrotha flags list --env prod
bivrotha promote dev prod [--kinds eventPolicy,sdkConfig,consent,flags] [--dry-run] [--yes] [--confirm-env prod]
```

`promote` copies the property-scoped config (event policy, SDK config, consent, flags) of one
environment's property to another's and shows the field-level diff first (`--dry-run` stops
there). It creates and updates; it never deletes. Environment-specific fields such as the SDK
endpoint stay as the target has them, and a prod target needs `--confirm-env prod`. Kinds that
are shared by every property of the org (schemas, audiences, journeys...) have nothing to copy.

In CI, skip `login` and set `BIVROTHA_TOKEN` (or pass `--token`).

## Getting started

### init

```
bivrotha init [--property <id>] [--env dev] [--no-install]
```

1. Detects the project: Next.js, React, Vue, Svelte, React Native, Node, Python, Go, Ruby, PHP, or
   plain HTML. The package manager comes from the lock file.
2. Creates a property (`dev` unless `--env` says otherwise) or uses `--property`.
3. Issues a server key.
4. Writes `.env.local` (Next.js) or `.env`: `BIVROTHA_PROPERTY_ID`, `BIVROTHA_API_KEY`,
   `BIVROTHA_EDGE_URL` and the browser-safe public key with the framework's public prefix. Other
   lines in the file are kept, and the file is added to `.gitignore`.
5. Installs the SDK (skip with `--no-install`).
6. Writes a snippet file (`bivrotha.ts`, `bivrotha.mjs`, `bivrotha_client.py` or `bivrotha.html`)
   and never overwrites an existing one.
7. Sends a test event and prints the next step.

### doctor

```
bivrotha doctor [--timeout 15] [--url <pageUrl>]... [--project <dir>] [--only account|page|project] [--json]
```

Three groups of checks. The account group always runs; `--url` adds the page group and `--project`
the project group. `--only` limits the run to the groups it names (comma-separated or repeated).

Account:

| Check        | What it does                                                                  |
| ------------ | ----------------------------------------------------------------------------- |
| token        | `GET /orgs` with the token                                                    |
| org          | an org is selected and the token can see it                                   |
| property     | `GET /properties/{id}`                                                        |
| domain       | the property's domain verification state                                      |
| edge key     | a dry-run event with the property id and secret                               |
| clock        | compares the local clock with the edge's `Date` header (fails beyond 60s)     |
| round trip   | sends a test event and waits for its receipt (`GET /v1/events/{id}`)          |
| profile      | reads the test subject's profile back                                         |
| deprecations | the deprecated routes, parameters, fields and event names your org still uses |

The `deprecations` row asks `GET /api/v1/deprecations` (the last 30 days): `pass` when nothing
deprecated is in use, `warn` listing each key with its call count, what to use instead and its
sunset date, `fail` when a sunset is under 30 days away, `skip` without a token or an org or when
the server has no such route. `bivrotha deprecations [--days N]` prints the same list (1 to 90 days,
default 30; `--json` for the whole answer, `items` and `sdkVersions`).

The last rows, `known-issues`, are the open [known issues](https://bivrotha.com/docs/known-issues)
that affect this setup: those of the CLI and of the `@bivrotha/*` packages of the project in the
current folder, at the versions in use, and those of the area (management API or edge) where a
check failed. Each is a `warn` with its workaround. One `pass` row when none applies; `skip` when
the list (`GET /api/v1/known-issues`) cannot be reached.

Page (`--url https://example.com`, repeatable). The page is fetched once (redirects followed, 10
seconds, 5 MB), then:

| Check       | What it does                                                                                                                                                                                         |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| page        | the page answered                                                                                                                                                                                    |
| csp connect | `connect-src` (or `default-src`) of every policy, header or `<meta>`, allows the endpoint the page calls: the `proxy` or `endpoint` its HTML names, else your edge URL (`--edge`)                    |
| csp script  | `script-src` allows the host of the SDK `<script>`; for the inline loader snippet, its hash or nonce is in the policy (the hash to add is printed) and the host it loads the SDK from is allowed     |
| sdk version | the version in the script URL is an exact version and matches the `manifest.json` published next to it                                                                                               |
| sri         | the script's `integrity` equals the manifest's hash for that file; a missing attribute is a warning, a different hash a failure                                                                      |
| preflight   | `OPTIONS <edge>/v1/batch?k=<public key>` with the page's origin is answered with `access-control-allow-origin`; the public key is read from the page, or from the property when a token is available |
| secret leak | no `bvk_` secret in the HTML or in its same-origin scripts (up to 30 files, 20 MB); the file and offset are printed, the key never                                                                   |

A `Content-Security-Policy-Report-Only` policy blocks nothing, so what it would block is a warning.
A page that bundles the SDK from npm has no SDK script tag: `csp script`, `sdk version` and `sri`
are skipped and `csp connect` still applies.

Project (`--project .`):

| Check         | What it does                                                                                                                                                                                                                                                         |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| sdk versions  | every `package.json` of the project (not `node_modules`) declares the same range of each `@bivrotha/*` package; a failure lists each range and its workspaces                                                                                                        |
| duplicate sdk | one installed copy of each `@bivrotha/*` package under any `node_modules` (links to one folder count once)                                                                                                                                                           |
| env           | each workspace that uses the SDK has the variables its framework reads, in a `.env*` file there or at the root, or in the environment: the public key under the framework's prefix for browser frameworks, `BIVROTHA_PROPERTY_ID` and `BIVROTHA_API_KEY` for servers |
| config drift  | when `bivrotha.yaml` exists and a token is available, the number of changes `bivrotha plan` would show, as a warning                                                                                                                                                 |

Every failure says what to do next. The exit code is 1 when any check fails, so `doctor` works as
a CI step. `--json` prints `{ "ok": false, "checks": [{ "check", "status", "detail" }] }` with
`status` one of `pass`, `warn`, `fail`, `skip`.

```
bivrotha doctor --only page --url https://example.com --url https://example.com/checkout --json
bivrotha doctor --only project --project .
```

### dev: a local edge

```
bivrotha dev [--port 8787] [--schemas ./schemas] [--strict] [--fixtures dev.yaml]
             [--config bivrotha.yaml] [--record out.ndjson] [--record-fixtures dev.yaml] [--json]
```

A local edge on `127.0.0.1` that answers every route the SDKs call, so a page or a service that
reads flags, profiles and recommendations runs offline and in CI. Point an SDK's `endpoint` at it;
any property id, secret or public key is accepted. No network, no test property.

Ingest: `/v1/events`, `/v1/batch`, `/v1/import`, `/v1/identify`, `/v1/traits`, `/v1/group` and
`/v1/pixel`. It checks the envelope the way the edge does (any UUID id or none, at least one
purpose, a subject, a time) and validates attributes against your `*.schema.json` files, naming the
field in every error. `--strict` quarantines events that have no schema. `GET /v1/events/{id}` and
`GET /v1/events` return what happened to each event.

Reads come from a fixtures file and from what the session received:

| Route                                                                   | Answer                                                                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /v1/sdk-config`                                                    | `sdkConfig`; `{"enabled": true}` when there is none                                               |
| `GET /v1/flags`, `/v1/flags/stream`                                     | `flags`, as the ruleset the SDKs evaluate                                                         |
| `GET /v1/profiles/{subject}`, `POST /v1/profiles/lookup`                | `profiles`, merged with traits sent to `/v1/identify` and `/v1/traits`                            |
| `GET /v1/profiles/{subject}/features`                                   | the profile's `features` (`keys` globs apply)                                                     |
| `GET`, `PUT`, `DELETE /v1/profiles/{subject}/preferences`               | the profile's `preferences`, then what the session wrote; `/preferences/history` lists the writes |
| `GET /v1/profiles/{subject}/messages`, `POST .../messages/read`         | `messages`                                                                                        |
| `GET /v1/segments/{id}/membership/{subject}`                            | whether the profile's `audiences` holds the id                                                    |
| `POST /v1/recommend`                                                    | `recommendations` by `slot`, then `catalog`, then `default`                                       |
| `POST /v1/lookalike`, `/v1/lookalike/score`                             | `lookalike.query` and `lookalike.scores` by seed                                                  |
| `GET`, `PUT`, `DELETE /v1/consent/{subject}`, `POST /v1/consent/revoke` | `consent`, then what the session recorded                                                         |
| `GET /v1/groups`, `GET`, `PUT`, `DELETE /v1/groups/{group}`             | `groups`, then `/v1/group` events and writes                                                      |
| `POST /v1/alias`, `/v1/visitor-tokens`                                  | the session's traits move to the account; an unsigned token                                       |
| `GET /v1/profiles/changes`, `/v1/profiles/changes/stream`               | preference changes made in the session                                                            |
| `GET /v1/limits`, `/v1/status`, `/healthz`                              | the edge's default limits, `status: ok`                                                           |

Stored consent is applied as on the edge: when a subject has a consent record and an event claims
no purpose it grants, the receipt is `{"status": "anonymous", "reason": "declined"}`; profile,
recommendation and lookalike reads answer `no_consent`. A subject with no record is not gated.

The fixtures file (`--fixtures`, default `dev.yaml` or `dev.json` in the current directory) is
YAML or JSON. Every key is optional:

```yaml
# dev.yaml
sdkConfig:
  sampling:
    default: 1
flags:
  new_checkout: # every visitor gets this variant
    variant: treatment
    value: true
  hero:
    bySubject: # one answer per subject, and a default
      u1:
        variant: b
    default:
      variant: a
profiles:
  u1:
    traits:
      plan: pro
    features:
      affinity:commerce.footwear: 0.8
    audiences:
      - vip
    preferences:
      newsletter: true
recommendations:
  home: # a slot or a catalog name; `default` answers any other
    - id: sku-1
      title: Red shoe
      price: 59
    - sku-2
lookalike:
  query: # the answer of POST /v1/lookalike
    conversion:
      rate: 0.04
  scores: # POST /v1/lookalike/score, by seed; `default` answers any other
    vip:
      score: 0.82
      percentile: 91
consent:
  u2:
    purposes:
      - analytics
    denied:
      - advertising
groups:
  acme:
    kind: company
    traits:
      tier: gold
    members:
      - u1
```

A flag may also be written in full, as in `bivrotha.yaml` (`default_variant`, `variants`, `rules`,
`rollout_pct`); it is then served as written. Fixture answers are fixed values: no ranking, scoring
or bucketing is computed, so use them to build and test the page, not to judge a model.

When a `bivrotha.yaml` is in the current directory (or with `--config <file>`), its `flags`,
`sdkConfig` and `schemas` blocks are the defaults and the fixtures file wins over them. A
`${env:NAME}` reference that is not set reads as empty, so no secret is needed.

Schemas, fixtures and the config file reload every two seconds.

`--record out.ndjson` appends every received event envelope as one JSON line (dry runs excluded),
ready for `bivrotha events import` or a test. `--record-fixtures dev.yaml` writes the fixtures plus
the session's traits, preferences, consent and groups as a fixtures file when you press Ctrl-C.

Browsers: every answer carries `access-control-allow-origin: *`, `access-control-max-age` and
`access-control-expose-headers: x-request-id, etag, retry-after`, and echoes `x-request-id` (or
sets one).

```
bivrotha dev --fixtures dev.yaml --record out.ndjson
curl -H 'origin: http://localhost:3000' 'http://127.0.0.1:8787/v1/flags?subject=u1'
```

### Recommendations before you have traffic

`bivrotha dev seed` fills a dev or test-mode property with a made-up shop: a catalog (default 200
items), and 300 people who each give consent, view 3 to 12 items over the last 14 days and sometimes
add to the cart and buy. It then folds the sessions into the recommendation signals and prints a
`bivrotha recommend` command per strategy. The same `--seed` writes the same data. A live property is
refused before anything is written. `--clean` removes the catalog and the seeded people.

```
bivrotha dev seed --property prop_dev --items 200 --sessions 300 --seed 1
bivrotha recommend seed-1-0001 --catalog seed --strategy for_you
bivrotha recommend nobody --catalog seed --strategy for_you --simulate '{"interests":{"shoes":0.9}}'
```

`--simulate` asks for a made-up person and needs a server key on a dev or test property; see
docs/recommendations.md.

## Events

```
bivrotha events send signup --data '{"plan":"free"}' [--subject anon-1] [--purpose PURPOSE_ANALYTICS] [--seq 7] [--dry-run] [--wait [--timeout-ms 3000]]
bivrotha traits set account:u1 --data '{"plan":"pro","trial":null}' --inc listings_count=1 --set-once first_connected=alpha --append channels=alpha --remove channels=old --unset legacy   # trait operators (EV-74)
bivrotha events tail [--name purchase] [--subject u1] [--status quarantined] [--json]
bivrotha events get <eventId>
bivrotha events held [--state quarantined|failed] [--reason r] [--name e] [--source s] [--from t] [--to t] [--all] [--counts]
bivrotha events replay <eventId...> | --ids a,b | [--state s] [--reason r] [--name e] [--source s] [--from t] [--to t] | --all [--dry-run] [--include-bot]
bivrotha events discard <eventId...> | --ids a,b | [--state s] [--reason r] [--name e] ... [--dry-run]
bivrotha events import events.ndjson [--limit 100]
bivrotha events import batch.json   # {"events": [...], "defaults": {...}}: defaults are sent once
bivrotha events import export.ndjson --backfill [--from mixpanel|posthog|amplitude|segment|rudderstack] [--account-ids] [--purpose-column consent]
```

`send` builds a valid envelope (UUIDv7 id, time, purposes). `import` takes NDJSON or a JSON array,
either full envelopes or the short form `{"event": "...", "properties": {...}, "subject": "..."}`,
and sends them to `/v1/batch` in batches. `--backfill` sends to `/v1/import` instead (events up to
395 days old, batches of 1,000, their own rate limit). `--from` reads another tool's raw event
export (see the [migration guides](https://bivrotha.com/docs/migrate/mixpanel)); its dedupe ids
become stable event ids, so running the same file twice adds nothing. `--account-ids` treats the
tool's distinct id as your user id (`accountId`) instead of an anonymous id. A row's own consent wins: a
`purposes` list (or comma text) on the row, or in the column `--purpose-column` names, is used for that
row, and `--purpose` covers the rest; a row with neither is not imported. `get` returns the
event's receipt, or finds it in quarantine or the dead-letter queue. `tail` streams until Ctrl-C.

## Lookups

```
bivrotha profile get <subject> [--purpose personalization] [--explain] [--include traits,interests] [--keys interest.fashion/*,trait.plan]
bivrotha profile changes [--after cursor] [--subject u1] [--kinds consent_changed] [--legacy]   # change feed (PRO-10); --kinds keeps those kinds only
bivrotha profile alias <anonymousId> <accountId>          # join at login: profileId, merged, eventsMoved
bivrotha group get <groupId> [--purpose analytics]       # account/group profile, rolled up
bivrotha group set <groupId> --data '{"traits":{"plan":"pro"},"addMembers":[{"subject":"u1"}]}'
bivrotha events delete --subject u1 --dry-run              # then without --dry-run
bivrotha events refund <eventId> [--amount 12.30 --currency EUR]
bivrotha events revenue --from 2026-12-01T00:00:00Z --to 2026-12-17T00:00:00Z [--subject email:a@b.co]
bivrotha events schema-settings [purchase]                # allowed changes, sensitive fields
bivrotha events schema-settings set --data '{"eventName":"purchase","compatibility":"minor","sensitive":{"email":["support"]}}'
bivrotha events policy [set --data '{"piiMode":"redact"}'] # PII mode, sampling, budgets
bivrotha events policy usage                               # today's use of every daily budget
bivrotha events quarantine release --name search --dry-run # events held past a budget go back in the pipeline
bivrotha events traces [--subject u1] [--event id] [--request id]   # debugger rows
bivrotha events explain <eventId>                          # why it was dropped, or applied, and the next step
bivrotha events tail --follow <id>                         # one person across identities
bivrotha events record --subject u1 --out fixtures.json    # a scrubbed test fixture (docs/guides/testing-with-fixtures.md)
bivrotha dev --fixtures fixtures.json                      # serve it locally; `dev replay fixtures.json` posts its events
bivrotha recommend <subject> --slot home [--limit 10] [--catalog items.json]
bivrotha recommend evaluate --slot home [--config boost.json] [--days 30] [--k 10] --wait   # offline: this change vs current
bivrotha flags eval <subject> [--name checkout_v2]
bivrotha audience members <audienceId> [--subject u1] [--purpose advertising] [--cursor c]
bivrotha consent get <subject>
bivrotha consent set <subject> --purpose analytics --purpose personalization [--deny advertising] [--notice v3] [--region EU]
bivrotha consent revoke <subject> [--purpose advertising] [--erase]
bivrotha consent tombstone get <subject>                   # was it erased, by what, does it still apply
bivrotha consent tombstone lift <subject> --reason "signed up again, ticket 123"
bivrotha identity contacts <subject>                       # emails and phones, masked (o***@example.com)
bivrotha identity contacts remove <subject> <id>           # take one off the subject; the id is from the list
bivrotha lookalike score --seed best_customers --account-id u1   # {score, percentile}
```

These calls go to the edge with the property id and secret (`BIVROTHA_PROPERTY_ID` and
`BIVROTHA_API_KEY`, or `use property` and `use key`).

## Aspects

```
bivrotha aspects list [--search age] [--domain demographics,parenting] [--sensitivity special] [--all]
  [--type enum] [--sources declared] [--purposes advertising] [--pii none] [--overridden true] [--enabled true] [--fields key,type] [--relations]
bivrotha aspects search "how often someone sells used clothes" [--limit 10]   # ranked, with score and reason
bivrotha aspects export [--index] [--no-relations] [--out map.ndjson]       # public copy of the map, no login
bivrotha aspects domains
bivrotha aspects domain override risk_fraud --purposes security,analytics [--personalization]   # what this org reads of a whole domain; `override clear <domain>` removes it
bivrotha aspects version                            # release number of the standard map
bivrotha aspects changes [--since 3] [--change reclassified,merged] [--affected] [--all]
bivrotha taxonomy list | propose --file nodes.json | proposals [--state pending]   # taxonomy v1 and your proposed nodes
bivrotha mappings put --event e --source-path /category --node n --match one_of:a,b   # value-matched mapping
bivrotha mappings bulk --event e --source-path /category --file rules.json | coverage [--values]
bivrotha aspects show demographics.age_band [--depth 2]
bivrotha aspects relations demographics.age_band       # in and out relations
bivrotha aspects override set demographics.age_band [--disabled] [--label "Age"] [--purposes analytics,personalization_site] [--explicit-consent true]
bivrotha aspects override clear demographics.age_band
```

## Analytics

```
bivrotha query series purchase --grain d --from 30d
bivrotha query funnel signup,activate,purchase --window 86400 --from 30d
bivrotha query retention --from 2026-12-01
bivrotha query breakdown purchase --by utm_source --from 30d
bivrotha query json '{"event":"purchase","groupBy":["utm_source"],"measure":{"sum":"revenue"}}'
```

Times are ISO 8601 or relative (`90m`, `24h`, `7d`). Add `--output csv` for a spreadsheet,
`--json` for a script.

## Resources

Each resource has `list`, `get`, `create`, `update` and `delete`, plus the actions shown.
Singletons (one object per org or property) read with `get` = `list` and write with
`create` = `update`; their `delete` restores the defaults. The few verbs that do not apply are
listed in `bivrotha <resource> --help` with the reason (for example consent receipts are
immutable, billing is computed from usage, and an empty member policy would drop every event).

| Resource               | Aliases                              | Actions                       | Notes                                                                                                             |
| ---------------------- | ------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| orgs                   | org                                  |                               | delete only an org with no properties                                                                             |
| properties             | property, props                      | verify                        |                                                                                                                   |
| keys                   | key                                  | rotate, revoke                | property-scoped                                                                                                   |
| tokens                 | token                                | revoke                        | `update` renames; scopes are fixed                                                                                |
| sources                | source                               |                               |                                                                                                                   |
| schemas                | schema                               |                               | addressed by event name                                                                                           |
| audiences              | audience                             |                               | `audience members <id>`                                                                                           |
| flags                  | flag                                 | kill                          | property-scoped; `flags eval <subject>`                                                                           |
| experiments            | experiment                           | start, stop, results          | design fields change only in draft                                                                                |
| journeys               | journey                              | run, publish, status, stats   | `status <id> --status live`; delete needs it paused                                                               |
| predictions            | prediction                           |                               | addressed by name                                                                                                 |
| destinations           | destination, dest                    | test                          |                                                                                                                   |
| connectors             | connector                            |                               | id is `<connector>/<sourceKey>`; update = purposes/mapping                                                        |
| transformations        | transformation, tx                   |                               |                                                                                                                   |
| models                 | warehouse, warehouse-models          | run                           | warehouse models                                                                                                  |
| warehouse-connections  | warehouse-connection, wh-connections |                               | update rotates secrets only                                                                                       |
| preference-definitions | preferences, prefs                   |                               | `update <key>` upserts a custom key                                                                               |
| audience-catalog       | audiences-catalog                    |                               | audience template catalog                                                                                         |
| catalogs               | catalog, recommendation-catalogs     |                               | recommendation catalogs (kind `catalog`)                                                                          |
| catalog-items          | items                                |                               | `--catalog <name>`; upsert by id; `patch` changes only the fields sent                                            |
| catalog-imports        | catalog-import                       |                               | `create --url <https url>` loads a file in the background; `get`, `list`, `delete` (cancel), `rejects <id>`       |
| recommendation-slots   | slots, catalog-slots, slot           |                               | upsert by name                                                                                                    |
| catalog-feeds          | feeds, feed                          | run, rotate-token             | `run <id> [--full true]` pulls now; update changes the feed in place                                              |
| computed-traits        | computed-trait, traits               |                               | upsert by name                                                                                                    |
| warehouse-exports      | warehouse-export, exports            |                               | update changes `active` only                                                                                      |
| sdk-config             | sdkconfig                            |                               | property-scoped singleton; delete restores defaults                                                               |
| handoff                |                                      |                               | `update <propertyId> --data '{"enabled":true}'`; delete turns it off                                              |
| rules                  | identity-rules, identity             |                               | singleton, versioned; delete saves the defaults                                                                   |
| users                  | user, members                        |                               | update changes role or scope; invite with `invitations`                                                           |
| consent-settings       | consent-config                       |                               | per property; delete clears overrides                                                                             |
| consent-purposes       | purposes                             |                               | read-only purpose vocabulary                                                                                      |
| consent-subject        | consent-receipts                     |                               | `get <subject>`; receipts are immutable                                                                           |
| billing                |                                      |                               | read-only: plan, usage, forecast                                                                                  |
| invoices               | invoice                              |                               | read-only billing invoices                                                                                        |
| invitations            | invitation, invites, invite          |                               | invite by email; no update (re-invite)                                                                            |
| event-policy           |                                      |                               | property-scoped singleton; delete restores defaults                                                               |
| schema-settings        |                                      |                               | per event; delete restores defaults                                                                               |
| member-policy          | member-policies                      |                               | singleton; no delete (would drop every event)                                                                     |
| preference-centre      | preference-center                    |                               | singleton; delete restores default branding                                                                       |
| billing-identity       |                                      |                               | singleton; delete unlinks                                                                                         |
| webhook-endpoints      | webhooks, webhook                    | test, deliveries, event-names | `webhooks create\|list\|get\|update\|delete`; `event-names --names current\|legacy` switches audience event names |
| service-accounts       | service-account                      | token                         | no update; `token <id> --name ci --expires-days 30` prints the token once                                         |
| roles                  | role                                 |                               | custom roles; `create` replaces one of the same name; assign as `custom:<name>`                                   |
| hostnames              | hostname                             | verify                        | `create --data '{"hostname":"data.example.com"}'`; `verify <hostname>` re-checks DNS and the certificate          |
| alert-channels         | alert-channel                        | deliveries                    | where alerts go; no update                                                                                        |
| monitors               | monitor                              | alerts                        | event volume monitors; `update <id> --data '{"paused":true}'`                                                     |
| reports                | report                               | run, share, unshare           | saved analytics reports; `run <id> [--format csv]`                                                                |
| dashboards             | dashboard                            | share, unshare                | groups of saved reports with one read-only link                                                                   |
| usage                  |                                      |                               | read-only: events per property and name; `--days n` or `--hours n`                                                |
| data-health            |                                      |                               | read-only: rates and levels over the last 30 days                                                                 |

Requests and the audit log are commands, not resources:

```
bivrotha requests get <requestId>          # an x-request-id or the id in an error: status, error code; exit 4 if unknown
bivrotha requests list [--status error|ok] [--source api|edge] [--since 1h] [--limit 50]
bivrotha audit list [--actor a] [--action key.] [--target t] [--since 24h] [--until iso] [--all]
bivrotha audit tail [--actor a] [--action x]   # polls every 2 s and prints new rows; Ctrl-C to stop
bivrotha audit export --from 30d [--to iso] --out audit.ndjson   # tamper-evident NDJSON with a chain_proof line
```

Data-subject requests are the `dsr` command (`dsr create|ls|get`), not a resource.

```
bivrotha properties list
bivrotha properties create --data '{"environment":"dev"}'
bivrotha keys create --data '{"propertyId":"...","expiresInDays":90}'
bivrotha keys rotate <keyId> [--overlap-hours 24]   # old key valid for n hours; 0 revokes it now
bivrotha flags update checkout_v2 --file flag.yaml --env staging
bivrotha destinations test <id>
bivrotha catalog-items create --catalog shop --data '{"id":"sku1","title":"Shoe"}'
bivrotha experiments start <id>
```

Every config-as-code kind has a resource here: `catalog` is `catalogs`, `recommendationSlots`
is `recommendation-slots`, `catalogFeeds` is `catalog-feeds`, `computedTraits` is
`computed-traits`, `warehouseExports` is `warehouse-exports`, `sdkConfig` is `sdk-config`,
`identityRules` is `rules` and `consent` is `consent-settings`.

### Preferences

```
bivrotha preferences get <subject>
bivrotha preferences history <subject> [--limit 100]   # who or what set each value
bivrotha preferences set <subject> --data '{"newsletter":true}' [--source stated]
bivrotha preferences clear <subject> [--source stated|inferred|network|all]   # stated by default
bivrotha preferences import <file.ndjson|file.csv> [--source stated] [--actor import:legacy] [--set-at-column set_at]
```

`preferences clear` removes stated values by default and leaves inferred and network values in
place; `--source` chooses which sources go (`all`, or a list such as `inferred,network`).

`preferences import` writes preferences for many people through `PUT /api/v1/profiles/preferences/batch`,
1000 rows per call, and prints a summary per chunk. An ndjson row is
`{"subject": "account:1", "values": {"size": ["M"]}, "setAt": "2025-03-01T10:00:00Z"}` (`source`,
`confidence` and `actor` are optional); a csv file has a `subject` column, optional `source`,
`confidence`, `actor` and set-at columns, and one column per preference key (a cell that parses as
JSON is JSON, an empty cell leaves the key out). Rows that fail are written to
`<file>.failed.ndjson` with their error, and the exit code is 1 when any row failed.

`preferences list|update|delete` manage the definitions (`preference-definitions`).

Bodies come from `--data '<json>'`, `--data @file.json` or `--file file.json|yaml`. `--name x`
sets the `name` field.

## Aliases and shorthands

Every command takes `--help` with examples. The same names work everywhere: `--json` or `--output table|json|yaml|csv`, `--org`, `--property`, `--env`, `--profile`, each with an environment variable (`BIVROTHA_ORG`, `BIVROTHA_PROPERTY_ID`, `BIVROTHA_ENV`, `BIVROTHA_PROFILE`) and a default kept in the profile (`bivrotha use org|property|profile <id>`), so later commands need no ids. Without a terminal the CLI never prompts: pass `--yes` or the token.

Verbs of every resource have short forms. A verb the resource defines itself (an action such as `keys rotate`) always wins.

| Short form | Is |
|---|---|
| `bv <resource> ls` | `list` |
| `bv <resource> show <id>` | `get` |
| `bv <resource> new` | `create` |
| `bv <resource> add` | `create` |
| `bv <resource> edit <id>` | `update` |
| `bv <resource> rm <id>`, `remove` | `delete` |

Built-in command aliases (they never shadow a command or a resource):

| Alias | Is |
|---|---|
| `bv switch ...` | `bv use ...` (set the org, property or profile) |
| `bv tail ...` | `bv events tail ...` (live events) |
| `bv send <name> ...` | `bv events send <name> ...` (a test event) |

Your own aliases live in `config.json` next to your profiles:

```
bivrotha alias set ev "events tail --limit 20"    # then: bv ev
bivrotha alias list
bivrotha alias rm ev
```

An alias replaces only the first word, does not expand again, and a name that is already a command or resource is refused.

`bivrotha keys create --snippet [--property id]` creates the key and also returns the code to paste for the framework found in the current directory, the file it belongs in and the variables to set.

Repetitive flows as one command:

| Command | What it does |
|---|---|
| `bv quickstart` | `init`, then waits (`--timeout`, default 30 s) until the edge has the test event and says what happened to it; exit 1 and a pointer to `doctor` when it never shows up |
| `bv events last [n]` | the newest `n` events (default 10); `events list --limit n` |
| `bv audience size <name or id>` | one audience's current size |
| `bv consent get <subject>`, `bv consent set <subject> --purpose p` | read and write one person's consent |
| `bv profile <subject>` | `profile get <subject>` |
| `bv status` | API and edge health, the current context (profile, org, property, URLs) and plan usage, with the next command to run; `status show\|incidents\|maintenance\|impact` stay as they were |
| `bv diff <file>` | `bv plan <file>` |
| `bv open <kind> [id]`, `bv where <kind> [id]` | the dashboard page of a resource, or the list page of a kind when you give no id (`open` opens the browser on a terminal, `--no-browser` and CI print only; `where` never opens). The origin comes from your property links or `BIVROTHA_DASHBOARD_URL` |

Other one-liners: `bivrotha init` (config and SDK snippet for the detected framework), `bivrotha doctor` (diagnose a broken integration), `bivrotha events send|tail`, `bivrotha consent get <subject>`, `bivrotha profile get <subject>`, `bivrotha open <kind> <id>` (the dashboard page of a resource).

## Config as code

The file covers every config kind listed under [Config as code](#config-as-code) at the top of this page.

```
bivrotha export --out bivrotha.yaml        # start from the live account (alias: pull)
bivrotha plan bivrotha.yaml                # adds (+), changes (~) and deletes (-)
bivrotha plan bivrotha.yaml --prune --target destinations/hook --out plan.json --detailed-exitcode
bivrotha apply bivrotha.yaml [--prune] [--yes]
bivrotha apply --plan plan.json
bivrotha plan bivrotha.yaml --property web  # only that property's resources (also apply and export)
bivrotha export --out bivrotha.yaml --check # exit 2 when the file differs from the live account (CI)
# rename an item without losing it: add `renamedFrom: <old name>` to it; plan shows "move from <old>"
bivrotha config validate bivrotha.yaml     # offline: schema, references, secrets; exit 5 with file:line:col
bivrotha config fmt bivrotha.yaml --check  # canonical order and indent, comments kept (--write to apply)
bivrotha plan bivrotha.yaml --on-drift adopt --write   # copy dashboard edits into the file, line by line
bivrotha export --split config --out bivrotha.yaml     # one file per kind plus schemas/*.schema.json
```

The YAML reader handles anchors, aliases and merge keys (`<<: *name`); tags and multiple
documents are rejected with a line and column. `include: ["config/*.yaml", "schemas/*.schema.json"]`
splits the file; the same item in two files is an error that names both, and `--target-file`
limits a run to one file. See [config as code](https://bivrotha.com/docs/config-as-code).

- `plan` compares only the fields the file names, so values the server manages never show as
  drift. A dashboard edit to a field the file names appears as a change (`~`) back to the file's
  value.
- `--target kind` or `--target kind/name` limits the plan to those resources. It can be repeated.
- `--detailed-exitcode` exits 0 when there are no changes, 2 when there are changes, and 1 on
  error.
- `--out plan.json` saves the plan. `apply --plan plan.json` recomputes it and refuses to run if
  the live state or the file changed since, so what was reviewed is what gets applied.
- `${env:NAME}` in the file is read from the environment. A missing variable is an error, never an
  empty string. `export` writes destination secrets this way and lists the variables to set.
- `apply --dry-run` prints the plan and writes nothing. For each changed `retention` policy, `plan`
  and `apply --dry-run` also print how many stored events it would delete on the next hourly run.
- `apply` asks before changing anything and counts deletions. On a non-terminal it needs `--yes`.

## Typed tracking code

`bivrotha generate` is the one generator for the tracking plan. It reads schema files, the live
registry or a URL, and every doc points here.

```
bivrotha generate ./schemas --out ./gen --format ts|ts-augment|zod|swift|kotlin|python|go|dart|json-schema|proto
bivrotha generate --live --out ./gen --format ts-augment     # the registry, with your login
bivrotha generate ./schemas --out ./gen --watch
bivrotha generate --registry https://.../schemas --out ./gen
bivrotha generate ./schemas --check ./src [--call analytics.track,trackEvent]
bivrotha generate ./schemas --biome ./bivrotha-events.grit   # Biome 2 lint plugin: unknown event names
bivrotha generate flags --live --property <id> --out ./gen
bivrotha generate --api --out ./gen --format ts-augment       # the effective plan, vocabulary included (EV-64)
bivrotha generate --api --property <id> --out ./gen --if-changed   # exits 0, writes nothing on a 304
bivrotha schema validate ./schemas
bivrotha schema compat ./old ./new             # exit 1 when a breaking change lacks a major bump
bivrotha schema review ./old ./new --src ./src # the pull request comment (below)
```

`--api` reads `GET /schemas/bundle` with your login: the property's schemas, else the org's, else the
standard vocabulary, as one JSON Schema document. The trait plan (the schema registered as `traits`)
becomes a `Traits` type (`Register.traits` in `ts-augment`) in every format, never an event.
`--if-changed` sends the ETag saved with the last output (a `<file>.etag` beside it, or `x-bv-etag` in a
`--format json-schema` file) and leaves the output alone on a `304`. `--registry` also reads a saved
bundle file.

Sources:

- `<schema-dir>`: `*.schema.json` files, validated first.
- `--live`: `GET /api/v1/schemas` with the stored login and org (`--profile`, `--org`,
  `--property`, `--env` as on every command). The latest version of each event is used.
- `--registry <url>`: an array of schemas or registry rows. The login's token is sent only when
  the URL is on the login's own API host.

`--out` is a directory (each format has a file name) or, when it ends in an extension, the file
itself (`--out src/types/events.d.ts`).

Typed `track()` with no type parameter (`--format ts-augment`, or `--format ts --augment`) writes
`bivrotha-events.d.ts`:

```ts
export type Events = {
  signup: { plan: "free" | "pro"; seats?: number };
};

declare module "@bivrotha/sdk" {
  interface Register {
    events: Events;
  }
}
```

Keep the file inside a folder your `tsconfig.json` includes. `track`, `instance().track`,
`useTrack()` and plugins are then checked against the plan. `--register=@bivrotha/sdk,@bivrotha/node,@bivrotha/react-native`
writes one block per package (default `@bivrotha/sdk`; each package named must be installed) and
`--no-register` writes only the type. A field is optional unless `required`; extra fields are
errors unless the schema sets `additionalProperties: true`.

Runtime validators:

- `--validators` (with `ts` or `ts-augment`) also writes `events.validators.ts`:
  `export const schemas = { <event>: <JSON Schema> } as const`, the input of the browser SDK's
  `init({ validate: "warn", schemas })`. No dependency.
- `--format zod` writes `events.zod.ts`: one `z.object` per event and a `schemas` map, for code
  that already uses zod.

Checking usage (`--check <src-dir>`) exits 1 when code tracks an event that has no schema, naming
the file and the event. It scans `track(...)`, `capture(...)` and `logEvent(...)` calls with a
literal name, behind any receiver (`bv.track`, `this.track?.()`). Name your own wrapper functions
with `--call analytics.track,trackEvent`, or once in `./bivrotha.yaml` so CI and editors agree:

```yaml
codegen:
  calls: [analytics.track, trackEvent]
```

It prints `checked N call sites in M files`. Zero call sites is exit 1 with a hint to pass
`--call`, so a scan that found nothing cannot pass silently.

Typed flags: `generate flags` reads the property's flags (`--live`) or the `flags` block of a
config file (`bivrotha generate flags bivrotha.yaml --out ./gen`) and writes `flags.ts`:

```ts
export type FlagKey = "checkout" | "new_nav";

export interface Flags {
  checkout: { variant: "control" | "b"; value: "control" | "b" };
  new_nav: { variant: "off" | "on"; value: boolean };
}

declare module "@bivrotha/sdk" {
  interface Register {
    flags: Flags;
  }
}
```

The value type comes from each variant's JSON value; a variant without a value has its key as the
value. `flag()` and `flagValue()` then check keys, variants and fallbacks. `--register` and
`--no-register` work as above.

Each event becomes one type carrying its wire name (`eventName`), with nested objects as nested
types and optional fields where the schema does not require them. `--check` scans `track(...)`,
`capture(...)` and `logEvent(...)` calls with a literal name.

Compatibility levels for `schema compat` are `none`, `minor` (an optional field added) and `major`
(a field removed, a new required field, a type change).

The GitHub Action in `action/` runs `schema validate` and `schema compat` on pull requests. It is
deprecated: use `bivrotha-dev/bivrotha-action` with `mode: schema-check`, which runs the same two
commands. Both pass their inputs to the shell through environment variables, never as pasted text.
Pin the action by commit and give the job the permissions it needs:

```yaml
permissions:
  contents: read
  pull-requests: write # for the plan or review comment; add id-token: write when the token is OIDC
steps:
  - uses: actions/checkout@v4
  - uses: bivrotha-dev/bivrotha-action@<40-character commit sha> # v1.x.y
    with:
      mode: schema-check
      base: base/schemas
```

### Review schema changes in a pull request

`bivrotha schema review <base-dir> <head-dir>` compares the schema files of the base branch with the
pull request and prints one Markdown comment (`--format json` for a script):

- a summary line with the verdict: `breaking` (a breaking change without the major `x-version` bump
  it needs, so the command exits 1), `major` (breaking, bumped), `minor` or `none`;
- a table of the events that changed, their version and the fields added, removed or retyped;
- with `--src <dir>`, the call sites (`file:line`) of every changed event, found with the same
  scanner as `generate --check` (`--call analytics.track,trackEvent` or `codegen.calls` add wrapper
  names);
- with a token and org (`--org`, `BIVROTHA_TOKEN`), the audiences, journeys, destination mappings
  and filters, computed traits, transformations, flags and experiments that read a removed or
  retyped field, with a link to their dashboard page (`POST /api/v1/schemas/impact`). When that call
  fails the comment says so and the review still stands;
- when it is breaking, a footer with the failing rule.

A directory that does not exist counts as no schemas, so the first pull request that adds schemas
passes. In the action, `mode: schema-check` runs `schema validate`, then `schema review`, and posts
the result as one sticky comment (the first line is `<!-- bivrotha-schema-review -->`; a push
updates the comment instead of adding another):

```yaml
- uses: bivrotha-dev/bivrotha-action@<40-character commit sha> # v1.x.y
  with:
    mode: schema-check
    base: base/schemas
    src: src
    org: ${{ vars.BIVROTHA_ORG }}
    token: ${{ secrets.BIVROTHA_TOKEN }}
```

## Importing tracking plans

```
bivrotha schema import plan.json --out ./schemas                  # Segment Protocols / RudderStack plan
bivrotha import rudderstack plan.json --out ./schemas
bivrotha import amplitude taxonomy.csv --out ./schemas            # Amplitude Data CSV export
bivrotha import mixpanel lexicon.json --out ./schemas             # Mixpanel Lexicon schemas export
bivrotha import posthog event_definitions.json --out ./schemas    # PostHog event definitions API
bivrotha import ga4 events.csv --out ./schemas                    # GA4 Events report CSV or a JSON list
bivrotha import segment workspace.json [--out config.json] [--map slug=catalogId]   # sources and destinations
```

Every importer prints what it could not convert and why. Fields of type `object` are not
converted, and PostHog's `$` events and GA4's automatic events are reported, not imported.

## Migrating from another tool

```
bivrotha migrate compare --counts old.csv [--from amplitude|mixpanel|posthog|segment|rudderstack|ga4] [--start 2026-12-01 --end 2026-12-14] [--map "Old Name=new_name"] [--property <id>] [--tolerance 0.15] [--uniques] [-o json|csv]
bivrotha import <tool> people users.ndjson --purpose analytics [--purpose-column c] [--namespace ns] [--account-ids] [--dry-run]
bivrotha import <tool> merges aliases.ndjson [--dry-run]
bivrotha import <tool> cohorts cohorts.json [--members members.csv] [--out bivrotha.json] [--purpose analytics]
```

`migrate compare` reads the old tool's daily counts per event (a CSV of `event,day,count[,uniques]`,
or the columns the tool's own export has with `--from`), reads Bivrotha's `analytics/series` and
`/usage`, and prints per event the totals, the ratio, the median ratio, and the likely cause: consent
(expected), quarantine, rejected, a transformation, duplicates, a missing call site, or an unmapped
name. It exits 1 when an event is outside `--tolerance` of the median. The cause is an estimate; the
raw numbers are printed beside it.

`import <tool> people` sends each person's traits as one identify event through an import run (the
backfill lane; nothing goes downstream; audit-logged as `import.create`) and maps the tool's id as
`ext:<namespace>:<id>` (`--namespace` defaults to the tool; `--account-ids` makes it an account id).
There is no default consent: give `--purpose`, or a purposes list per row (`--purpose-column`),
which wins. `merges` joins an anonymous id to an account with one alias call per pair.
`cohorts` writes config as code: rule cohorts (property filters, "did event N times in D days",
and/or/not) become rule audiences, every other cohort a static audience with the reason in the
`unmapped` report, and `--members` writes one `<name>.members.csv` per static audience to load with
`bivrotha audience members add <id> --file <name>.members.csv` after `bivrotha apply`.

## Any API call

Every management endpoint is reachable without a dedicated command; the dashboard's
"Copy as CLI" tab prints these. Org comes from your profile (or `BIVROTHA_ORG`).

```
bivrotha api GET '/keys?propertyId=PROPERTY_ID'
bivrotha api PUT '/properties/PROPERTY_ID' --data '{"sharingMode":"private"}'
bivrotha api POST /orgs/ORG_ID/verification
```

## Webhooks

Manage the org's endpoints with the `webhook-endpoints` resource (also reachable as `webhooks`):

```
bivrotha webhooks create --data '{"url":"https://example.com/h","events":["audience.entered"]}'
bivrotha webhooks list | get <id> | update <id> --data '{"enabled":false}' | delete <id>
bivrotha webhooks test <id>                  # a signed webhook.test now
bivrotha webhooks deliveries <id>            # recent deliveries
bivrotha webhooks event-names --names current|legacy   # audience event names of every endpoint
bivrotha webhooks event-types                # the types an endpoint can subscribe to
```

Work with a receiving server:

```
bivrotha webhooks listen --port 8788 --forward-to http://localhost:3000/hook --secret $SECRET
bivrotha webhooks verify --secret $SECRET --signature 't=..,v1=..' --file body.json
bivrotha webhooks sign --secret $SECRET --file body.json
bivrotha webhooks trigger http://localhost:3000/hook --secret $SECRET --event destination.delivery
bivrotha webhooks listen --relay --forward-to http://localhost:3000/hook --secret $SECRET
bivrotha webhooks relay create [--hours 24] | list | delete <relayId>
```

The signature is `X-Bivrotha-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`,
the same scheme as the delivery service. `verify` accepts several `v1` values, for secret rotation,
and a 300-second timestamp tolerance (`--tolerance`). `listen` verifies each delivery, prints it
and forwards the exact body and headers to your app. The secret can also come from
`BIVROTHA_WEBHOOK_SECRET`.

Production cannot reach 127.0.0.1, so `listen --relay` creates a hosted relay URL (printed on
start, deleted on Ctrl-C) and streams what it receives. Point a `webhook.cli_relay` destination
(`relay_url`) or a management webhook at it. `--relay-id <id>` reuses a relay from
`webhooks relay create`. With `--output json|yaml|csv` each delivery is one record.

## Output, scripting and exit codes

Every command takes `--json` or `--output table|json|yaml|csv`, `--quiet`, `--no-color` and
`--help`. Prompts appear only on a terminal: without one, `apply` and `promote` need `--yes`, and
`login` needs `--token` or `--with-token`. Errors go to stderr with the API's error code, field and
request id. An HTML page returned instead of JSON is reported as an error. A plan limit prints
`plan_upgrade_required: <feature> needs the <plan> plan`; a stale cursor prints `invalid_cursor: ...`.

Every `list` takes `--sort -createdAt,name`, `--limit n`, `--cursor c` and `--search q`; `--all`
follows `nextCursor` to the last page with the same sort. With `--json`, `--output yaml` or `--output csv`
the items stream out as they arrive (one JSON line, YAML document or CSV row each); a table prints at the end.

| Code | Meaning                                                         |
| ---- | --------------------------------------------------------------- |
| 0    | success                                                         |
| 1    | error, or a failed `doctor` check                               |
| 2    | usage error, or changes present with `plan --detailed-exitcode` |
| 3    | authentication or permission (401, 403, no token)               |
| 4    | not found (404)                                                 |
| 5    | invalid request (400, 409, 422) or plan drift                   |
| 6    | service unavailable (5xx, 429, network)                         |
| 7    | approval needed: `apply` of a plan with sensitive changes       |

## Environment variables

These names are shared with the MCP server and the SDKs.

| Variable                              | Use                                                                              |
| ------------------------------------- | -------------------------------------------------------------------------------- |
| `BIVROTHA_TOKEN`                      | management API token (overrides the keychain)                                    |
| `BIVROTHA_API_URL`                    | management API origin, default `https://app.bivrotha.com`                        |
| `BIVROTHA_EDGE_URL`                   | edge origin, default `https://edge.bivrotha.com`                                 |
| `BIVROTHA_ORG`                        | org id                                                                           |
| `BIVROTHA_PROPERTY_ID`                | property id for edge calls                                                       |
| `BIVROTHA_API_KEY`                    | property secret (`bvk_...`) for edge calls                                       |
| `BIVROTHA_PROFILE`                    | profile name                                                                     |
| `BIVROTHA_ENV`                        | environment name (same as `--env`)                                               |
| `BIVROTHA_ENV_SPACE`                  | environment data space of management calls (same as `--env-space`)               |
| `BIVROTHA_CONFIG_DIR`                 | config directory, default `~/.config/bivrotha` (`%APPDATA%\bivrotha` on Windows) |
| `BIVROTHA_API_TOKEN`, `NET_API_TOKEN` | deprecated aliases of `BIVROTHA_TOKEN`, removed in 1.0                           |
| `BIVROTHA_WEBHOOK_SECRET`             | secret for `webhooks` commands                                                   |
| `BIVROTHA_NO_UPDATE_NOTIFIER`         | turns off the update notice                                                      |

Precedence: flags, then `BIVROTHA_*`, then the deprecated `NET_API_URL`, `NET_API_TOKEN` and
`NET_ORG` (with a warning), then the profile. For the token the order is `--token`, `BIVROTHA_TOKEN`,
`BIVROTHA_API_TOKEN`, `NET_API_TOKEN`, then the stored login; the two deprecated names print a
warning on stderr.

## Environment data spaces

`--env-space prod|staging|dev` (or `BIVROTHA_ENV_SPACE`) sends `?environment=` on every management call of
the command, so `bivrotha profiles list --env-space dev` reads the dev space of an org with environment
isolation instead of production. Default `prod`; a space of an org without isolation is
`409 environment_isolation_off`. A command that names a property finds the space itself.

## Test mode

`--test` (or `BIVROTHA_TEST=1`) marks every edge call of the command as a test call, with the header
`X-Bivrotha-Test: 1`: `events send`, `events import`, `profile`, `recommend`, `doctor` and the rest.
The edge validates and answers as usual and keeps the events out of profiles, audiences, destinations,
billing and the network; reads return real data. `--test=0` beats the environment.

```bash
bivrotha events send item_viewed --test          # prints a receipt with status test
bivrotha properties update <id> --test-mode on   # every call to the property is a test call
bivrotha keys update <id> --test-mode off
```

`bivrotha dev` accepts the marker and echoes `Bivrotha-Test: 1`. See
[Test mode and sandboxes](https://bivrotha.com/docs/guides/test-mode).

## Shell completion and updates

```
source <(bivrotha completion bash)      # ~/.bashrc
source <(bivrotha completion zsh)       # ~/.zshrc
bivrotha completion fish > ~/.config/fish/completions/bivrotha.fish
bivrotha completion powershell | Out-String | Invoke-Expression   # $PROFILE
bivrotha --version
```

On a terminal the CLI checks the npm registry at most once a day and prints a line when a newer
version exists. It never checks in CI (`CI` set) or with `BIVROTHA_NO_UPDATE_NOTIFIER`.

## Server routes this version expects

Most commands use routes the API serves today. These depend on routes that are being added. They
fall back where they can and report a clear error where they cannot:

- `POST /api/v1/auth/device` and `/api/v1/auth/device/token` (RFC 8628) for device login. Without
  them, `login` falls back to pasting a token.
- `GET /v1/events/{id}` (event receipts) for `events get` and the `doctor` round trip. Without it,
  `events get` searches quarantine and dead letters.
- `GET /v1/profiles/{subject}` (one-call profile). Without it, the CLI reads `/features`.
- `GET|PUT|DELETE /v1/consent/{subject}` for `consent`.
- `GET /api/v1/events/tail` (live event stream). Without it, `tail` follows the delivery log.
- `GET /api/v1/audiences/{id}/members`.

This repository is a read-only mirror of the SDK in the Bivrotha monorepo. Open issues [here](https://github.com/bivrotha-dev/bivrotha-cli/issues/new?template=sdk.yml);
changes land upstream and sync automatically.

## Commands by release

The release that added each command, sub-command, resource and global flag. `bivrotha help <command>` prints the same. Generated by `node tools/sdk-since.mjs`.

<!-- since:commands:start -->
| Command, resource or flag | Since |
|---|---|
| `--api` | 0.2.0 |
| `--dry-run` | next release |
| `--edge` | 0.2.0 |
| `--env` | 0.2.0 |
| `--env-space` | next release |
| `--help` | 0.2.0 |
| `--json` | 0.2.0 |
| `--no-color` | 0.2.0 |
| `--org` | 0.2.0 |
| `--output` | 0.2.0 |
| `--profile` | 0.2.0 |
| `--property` | 0.2.0 |
| `--quiet` | 0.2.0 |
| `--token` | 0.2.0 |
| `--version` | 0.2.0 |
| `account` | 0.4.0 |
| `account-import` | 0.4.0 |
| `account-imports` | 0.4.0 |
| `agents` | next release |
| `alert` | next release |
| `alert-channels` | next release |
| `alerts` | next release |
| `alias` | next release |
| `alias list` | next release |
| `alias rm` | next release |
| `alias set` | next release |
| `analytics` | 0.4.0 |
| `analytics-jobs` | next release |
| `annotations` | next release |
| `api` | 0.3.0 |
| `apply` | 0.2.0 |
| `approval` | 0.4.0 |
| `aspect` | 0.4.0 |
| `aspect-collisions` | next release |
| `aspect-domains` | next release |
| `aspect-mappings` | next release |
| `aspects` | 0.4.0 |
| `attribution` | next release |
| `attribution codes` | next release |
| `attribution settings` | next release |
| `attribution touch-types` | next release |
| `audience` | 0.2.0 |
| `audience history` | next release |
| `audience members` | 0.2.0 |
| `audience size` | next release |
| `audience-catalog` | 0.2.0 |
| `audience-destinations` | 0.4.0 |
| `audiences` | 0.4.0 |
| `audit` | 0.4.0 |
| `auth` | 0.4.0 |
| `billing` | 0.4.0 |
| `billing-identity` | 0.4.0 |
| `billing-portal` | next release |
| `billing-profile` | next release |
| `catalog` | next release |
| `catalog-category-map` | next release |
| `catalog-changes` | next release |
| `catalog-complements` | next release |
| `catalog-feeds` | 0.2.0 |
| `catalog-imports` | 0.4.0 |
| `catalog-items` | 0.2.0 |
| `catalog-owners` | next release |
| `catalog-synonyms` | next release |
| `catalog-triggers` | next release |
| `catalog-vectors` | 0.4.0 |
| `catalogs` | 0.4.0 |
| `changelog` | 0.4.0 |
| `collaborations` | next release |
| `completion` | 0.2.0 |
| `completion bash` | 0.2.0 |
| `completion fish` | 0.2.0 |
| `completion powershell` | next release |
| `completion zsh` | 0.2.0 |
| `computed-trait-sets` | next release |
| `computed-traits` | 0.2.0 |
| `config` | 0.4.0 |
| `conformance` | next release |
| `connector` | 0.4.0 |
| `connectors` | 0.4.0 |
| `consent` | 0.2.0 |
| `consent get` | 0.2.0 |
| `consent revoke` | 0.2.0 |
| `consent set` | 0.2.0 |
| `consent tombstone` | 0.4.0 |
| `consent-keys` | 0.4.0 |
| `consent-notices` | next release |
| `consent-purposes` | 0.2.0 |
| `consent-region-groups` | 0.4.0 |
| `consent-settings` | 0.4.0 |
| `consent-subject` | 0.2.0 |
| `consent-subjects` | 0.4.0 |
| `consent-timeline` | next release |
| `conversions` | next release |
| `conversions get` | next release |
| `conversions reset` | next release |
| `conversions set` | next release |
| `custom-aspects` | 0.4.0 |
| `dashboards` | 0.4.0 |
| `data-health` | next release |
| `debug` | next release |
| `deprecations` | 0.4.0 |
| `dest` | 0.4.0 |
| `destination` | 0.4.0 |
| `destination-function-preview` | next release |
| `destination-oauth` | next release |
| `destinations` | 0.2.0 |
| `dev` | 0.2.0 |
| `diff` | next release |
| `dimensions` | next release |
| `dimensions backfill` | next release |
| `dimensions list` | next release |
| `dimensions set` | next release |
| `docs` | 0.4.0 |
| `doctor` | 0.2.0 |
| `drains` | next release |
| `drift` | next release |
| `dsr` | 0.4.0 |
| `edge-limits` | 0.4.0 |
| `embed-token` | next release |
| `embed-tokens` | next release |
| `env` | 0.2.0 |
| `env list` | 0.2.0 |
| `env rm` | 0.2.0 |
| `env set` | 0.2.0 |
| `event-policy` | 0.4.0 |
| `events` | 0.2.0 |
| `events get` | 0.2.0 |
| `events import` | 0.2.0 |
| `events last` | next release |
| `events list` | next release |
| `events replay` | 0.2.0 |
| `events send` | 0.2.0 |
| `events tail` | 0.2.0 |
| `experiments` | 0.3.0 |
| `experiments create` | 0.3.0 |
| `experiments delete` | 0.3.0 |
| `experiments get` | 0.3.0 |
| `experiments list` | 0.3.0 |
| `experiments results` | 0.3.0 |
| `experiments start` | 0.3.0 |
| `experiments stop` | 0.3.0 |
| `experiments update` | 0.3.0 |
| `explain-templates` | 0.4.0 |
| `export` | 0.2.0 |
| `exports` | next release |
| `feedback` | 0.4.0 |
| `flag` | 0.4.0 |
| `flags` | 0.4.0 |
| `function-destinations` | next release |
| `generate` | 0.2.0 |
| `group` | 0.4.0 |
| `group-proposals` | next release |
| `group-token-policy` | next release |
| `groups` | 0.4.0 |
| `handoff` | 0.4.0 |
| `help` | 0.2.0 |
| `history` | 0.4.0 |
| `hostnames` | 0.4.0 |
| `identity` | 0.4.0 |
| `identity-kinds` | 0.4.0 |
| `import` | 0.2.0 |
| `import amplitude` | 0.2.0 |
| `import ga4` | 0.2.0 |
| `import mixpanel` | 0.2.0 |
| `import posthog` | 0.2.0 |
| `import rudderstack` | 0.2.0 |
| `import segment` | 0.2.0 |
| `imports` | next release |
| `init` | 0.2.0 |
| `integration` | 0.4.0 |
| `integrations` | 0.4.0 |
| `interest` | 0.4.0 |
| `interests` | 0.4.0 |
| `invitations` | 0.4.0 |
| `invoices` | 0.4.0 |
| `job` | 0.4.0 |
| `jobs` | 0.4.0 |
| `journey-settings` | next release |
| `journeys` | 0.4.0 |
| `key` | next release |
| `keys` | 0.4.0 |
| `labels` | 0.4.0 |
| `legal` | next release |
| `legal-processing-record` | next release |
| `licenses` | next release |
| `limits` | 0.4.0 |
| `links` | next release |
| `listings` | next release |
| `login` | 0.2.0 |
| `logout` | 0.2.0 |
| `lookalike` | 0.4.0 |
| `lookalike backtest` | 0.4.0 |
| `lookalike budget` | next release |
| `lookalike config` | 0.4.0 |
| `lookalike query` | 0.4.0 |
| `lookalike seeds` | 0.4.0 |
| `lookalike url-map` | next release |
| `lookalikes` | 0.4.0 |
| `lookup` | 0.4.0 |
| `mapping` | 0.4.0 |
| `mappings` | 0.4.0 |
| `market-ledger` | next release |
| `market-statements` | next release |
| `member-policy` | 0.4.0 |
| `meta` | next release |
| `metrics` | next release |
| `migrate` | next release |
| `milestones` | 0.4.0 |
| `model-preview` | 0.4.0 |
| `models` | 0.4.0 |
| `monitors` | 0.4.0 |
| `moves` | next release |
| `network` | 0.4.0 |
| `next-questions` | next release |
| `open` | 0.4.0 |
| `operator-access` | next release |
| `org-groups` | next release |
| `orgs` | 0.4.0 |
| `plan` | 0.2.0 |
| `prediction` | 0.4.0 |
| `predictions` | 0.4.0 |
| `preference-centre` | 0.4.0 |
| `preference-definitions` | 0.4.0 |
| `preferences` | 0.3.0 |
| `preferences clear` | 0.3.0 |
| `preferences delete` | 0.3.0 |
| `preferences get` | 0.3.0 |
| `preferences history` | 0.3.0 |
| `preferences list` | 0.3.0 |
| `preferences set` | 0.3.0 |
| `preferences update` | 0.3.0 |
| `prefs` | 0.4.0 |
| `profile` | 0.2.0 |
| `profile alias` | 0.3.0 |
| `profile changes` | 0.3.0 |
| `profile get` | 0.2.0 |
| `profile-journeys` | next release |
| `profile-panel` | 0.4.0 |
| `profiles` | 0.4.0 |
| `promote` | 0.2.0 |
| `properties` | 0.4.0 |
| `property` | 0.4.0 |
| `property-groups` | next release |
| `pull` | 0.2.0 |
| `pull-sources` | next release |
| `pulls` | next release |
| `query` | 0.2.0 |
| `query active` | next release |
| `query attributes` | next release |
| `query attribution` | next release |
| `query attribution-paths` | next release |
| `query breakdown` | 0.3.0 |
| `query content` | 0.3.0 |
| `query events` | next release |
| `query explain` | next release |
| `query funnel` | 0.2.0 |
| `query json` | 0.3.0 |
| `query paths` | next release |
| `query retention` | 0.2.0 |
| `query search-gaps` | next release |
| `query series` | 0.2.0 |
| `query subscriptions` | next release |
| `query time-to-convert` | next release |
| `quickstart` | next release |
| `readiness` | 0.4.0 |
| `recommend` | 0.2.0 |
| `recommend-settings` | 0.4.0 |
| `recommendation-slots` | 0.2.0 |
| `region-moves` | next release |
| `reports` | 0.4.0 |
| `request` | 0.4.0 |
| `requests` | 0.4.0 |
| `restore` | next release |
| `retention` | 0.4.0 |
| `revert` | 0.4.0 |
| `rights` | next release |
| `roles` | 0.4.0 |
| `rules` | 0.4.0 |
| `sa` | next release |
| `sandbox` | 0.4.0 |
| `schema` | 0.2.0 |
| `schema compat` | 0.2.0 |
| `schema import` | 0.2.0 |
| `schema validate` | 0.2.0 |
| `schema-of` | 0.4.0 |
| `schema-settings` | 0.4.0 |
| `schemas` | 0.4.0 |
| `scim-group-mappings` | 0.4.0 |
| `scim-tokens` | 0.4.0 |
| `scores` | next release |
| `sdk-config` | 0.2.0 |
| `sdks` | 0.4.0 |
| `search` | 0.4.0 |
| `security` | 0.4.0 |
| `security-policy` | 0.4.0 |
| `security-policy-report` | 0.4.0 |
| `send` | next release |
| `sender-domains` | next release |
| `service-account` | next release |
| `service-accounts` | next release |
| `shares` | next release |
| `sla` | 0.4.0 |
| `sla-claims` | 0.4.0 |
| `source` | 0.4.0 |
| `sources` | 0.4.0 |
| `sso` | 0.4.0 |
| `standing-queries` | next release |
| `status` | next release |
| `status impact` | next release |
| `status incidents` | next release |
| `status maintenance` | next release |
| `status show` | next release |
| `status-probes` | 0.4.0 |
| `store-retention` | 0.4.0 |
| `suggestions-report` | next release |
| `support` | 0.4.0 |
| `suppression` | next release |
| `suppressions` | next release |
| `switch` | next release |
| `switch key` | next release |
| `switch org` | next release |
| `switch profile` | next release |
| `switch property` | next release |
| `tail` | next release |
| `taxonomy` | 0.4.0 |
| `teams` | next release |
| `test-data` | 0.4.0 |
| `token` | 0.4.0 |
| `tokens` | 0.4.0 |
| `traits` | 0.4.0 |
| `transformations` | 0.4.0 |
| `trash` | next release |
| `usage` | 0.4.0 |
| `use` | 0.2.0 |
| `use key` | 0.2.0 |
| `use org` | 0.2.0 |
| `use profile` | 0.2.0 |
| `use property` | 0.2.0 |
| `users` | 0.4.0 |
| `version` | 0.2.0 |
| `visitor-token` | 0.4.0 |
| `visitor-tokens` | 0.4.0 |
| `warehouse` | next release |
| `warehouse-connections` | 0.4.0 |
| `warehouse-export` | next release |
| `warehouse-exports` | 0.2.0 |
| `wearer` | 0.4.0 |
| `wearers` | 0.4.0 |
| `webhook` | 0.4.0 |
| `webhook-endpoints` | next release |
| `webhooks` | 0.2.0 |
| `webhooks listen` | 0.2.0 |
| `webhooks relay` | 0.3.0 |
| `webhooks sign` | 0.2.0 |
| `webhooks trigger` | 0.2.0 |
| `webhooks verify` | 0.2.0 |
| `where` | next release |
| `whoami` | 0.2.0 |
<!-- since:commands:end -->
