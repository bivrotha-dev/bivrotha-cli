# Changelog

All notable changes to this SDK. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [semver](https://semver.org/) (see STABILITY.md).

## [Unreleased]

### Removed

- **Breaking** `flags` and `experiments` commands, `generate flags`, the `flags` and `experiments` config kinds (a file that still has either key fails with `unknown resource kind`), flags in `bivrotha dev`, and `variantStrategies` on recommendation slots.


## [0.5.0] - 2026-12-22

The deprecation-notice period and the release-candidate week were waived for this pre-1.0 release; see Migration.

### Fixed

- `--api` and `BIVROTHA_API_URL` work with or without the `/api/v1` suffix on every command; `plan --api https://host/api/v1` answered 404.

### Added

- `--property <id|name>` on `plan`, `apply` and `export`; `export --check` (exit 2 when the files differ from the live account); `export` now lists per-property kinds (flags, consent, ...) for every property, which it did not before; `renamedFrom` is refused with a reason on a kind whose API cannot rename in place (the list is derived from the management OpenAPI by a test); a test that round-trips every kind a generic fake can hold and fails for a kind with no coverage.
- `bivrotha quickstart`, `events last [n]`, `audience size <name>`, `profile <subject>`, `status` (health, context and usage), `diff` (alias of `plan`), `where <kind> [id]` and `open <kind>` (list page, opens the browser on a terminal; `--no-browser`). Every example under `--help` is checked against the command tree by a test.
- Config as code: `renamedFrom: <old name>` on an item makes a rename a move of the live resource (same id, no delete and create); `plan` prints `move from <old>` and the plan JSON carries `movedFrom`. Tests: a rename and an export, apply to an empty org, export round trip.
- Short verbs on every resource (`ls`, `show`, `new`, `add`, `edit`, `rm`, `remove`), built-in command aliases (`switch`, `tail`, `send`), user aliases (`bivrotha alias list|set|rm`, kept in `config.json`), `completion powershell`, `keys create --snippet` and an Examples block on every `--help`.
- `bivrotha analytics settings get|set [--min-cohort n] [--tz zone] [--week-start monday|sunday]` and the config kind `analyticsSettings` (AJ-89, MK-10): the org's analytics time zone, first day of the week and smallest group-scoped cohort.
- `bivrotha interests settings get|set`, `properties update --interest-attributes`, `profiles changes settings set --interest-rules --score-deltas --kinds-disabled`, and the config kind `interestSettings` (PF-33, PF-34, PF-37, PF-106); the `profileChanges` kind takes `interestRules`, `scoreDeltas` and `kindsDisabled`.
- `bivrotha consent import <file.ndjson|csv> [--dry-run] [--out rejected.ndjson]` (1,000 rows to a request, rejected rows saved, retries on `429`), `consent import --url <https> --wait` (a consent import job), `consent lookup --file ids.txt` and `consent proof <subject> [--out file] [--verify [--keys url|file]]` (checks the signature offline) (CS-17, CS-20).
- `audiences versions|rollback|overlap|templates [--vertical v]|from-template`, `audiences create --template <id> --name n --param k=v`, `audiences rename <id> <name>`, `audiences update` sends PATCH, `audiences delete --force`, `audience history <id> [--from --to | --days]` (up to 800 days) and `audience members <id> --subject s --explain` (AJ-20 to AJ-24, AJ-31).
- `bivrotha predictions scores <name>` lists every score of a model (`--min-score`, `--min-percentile`, `--sort`, `--all`), `bivrotha predictions history <name> --subject <id>` reads one person's score history, and `bivrotha profiles changes settings set --model <name> --model-bands 0.3,0.7` sets a model's own `score_moved` rule; the `profileChanges` config kind takes `models` (AJ-65).
- Config kinds `webhooks`, `reports`, `dashboards`, `roles`, `serviceAccounts`, `hostnames`, `alertChannels`, `lookalike`, `lookalikeSeeds`, `mappings`, `aspectOverrides`, `journeySettings` and `keys` (DX-67); `monitors` take `property` by name. Every kind with a labels resource takes `labels` and `description` (`PATCH /labels/{kind}/{id}`). `keys` take `rotateEveryDays`: `plan` prints `rotation due`, and `apply --rotate-due --secrets-out <file|->` rotates them and writes `NAME=secret` to a 0600 file, never to the log. `export` keeps `propertyId` where the kind names a property, writes singletons as maps and alert targets as `${env:}` references.
- `plan` and `apply` ignore the config state rows that Terraform and Pulumi registered (their digests are not drift of the file) and note `kind/key is managed by terraform` for each item the file also defines.

- `bivrotha query json '<json>' --async [--format csv|ndjson] [--out file.csv.gz]` queues a large query as a job, waits for it and saves the gzip file; `--all` follows `nextCursor` and returns every row; `bivrotha analytics-jobs list|get|delete`. Config kinds `reports` and `dashboards` (tags, `schedule.attach`, overrides) and the new monitor fields (`drop`, `any`, `dropFactor`, `baseline`, `filters`, `notifyRecovery`, `source`) (AJ-102, AJ-105, AJ-106).
- `bivrotha status show` and `status incidents [--days --kind --component --region]` (OP-68), and `status maintenance`, read the status host when `BIVROTHA_STATUS_URL` (or `--status-url`) names it, so they answer while the service is down; without it they ask the API host as before.
- `bivrotha traits import <file.csv|file.ndjson>` (EV-75) writes traits for many accounts through `POST /v1/traits/batch`, 1000 rows per request; `traits set --scope property` and `profile get --trait-property <id>` (EV-76).
- `bivrotha aspects propose --file p.json`, `aspects proposals list|show|withdraw` (PF-48) and `aspects question <key>... [--locale en]` (PF-57).
- `bivrotha profile export [--updated-after t] [--audience id] [--include a,b] [--source first_party] [--out file.ndjson.gz]` (PF-110): the profile export as ndjson, following the cursors; prints the `asOf` to pass next time. `bivrotha warehouse contracts [--dataset d]` (PF-111) prints the versioned column contracts. `profile get --class A,B` (PF-Q12) keeps only the traits of those signal classes. The `warehouseExports` config kind takes `include`, `includeDerived`, `contractVersion` and `csvFormulaGuard`.
- `bivrotha properties app-clients list|set`: the native apps registered on a property and what a
  public-key call with no Origin must prove (`open`, `visitor_token`, `attested`); and the config
  kind `propertyAppClients` for the same as code. Several command files may now share a first word
  (`properties origins`, `properties app-clients`): the first whose `when` takes the arguments runs.
- `bivrotha aspects search <q>` now calls the ranked `GET /aspects/search` (score and reason per hit); the substring filter is `aspects list --search`. `aspects list` gains `--type`, `--sources`, `--purposes`, `--pii`, `--explicit-consent`, `--overridden`, `--enabled`, `--fields` and `--relations`. `aspects export [--index] [--no-relations] [--out file]` downloads the public copy of the map without a login and keeps its ETag.
- `bivrotha drift [<config.yaml>] [--env e] [--exit-code] [--json]`: the managed resources someone edited outside the file since the last apply, as the server marked them (`GET /config/drift`) and, with a file, those whose live value no longer matches what the last apply wrote. `--exit-code` exits 2 when there are any.
- `apply` writes in a fixed order (what others refer to first; deletes in the reverse order), sends `x-config-apply` on every write so the server does not mark its own writes as drift, and, when a change fails, records what succeeded (`PUT /config/state` with `partial: true`, the approval stays open) and prints what was applied, what failed and what was not tried, with the command that continues. `--json` prints `{applied, failed: {kind, name, status, code}, pending, resume: {digest}}`. Exit 1.
- `apply --resume <digest>`: applies the rest of a plan whose apply failed, under the approval of the whole plan. A plain re-run finds that approval too.
- `apply --atomic`: sends every change as one all-or-nothing `POST /batch`; a kind whose write is several calls stops it before any write (`--atomic: cannot include <kinds>`).
- `consent-notices impact --data '{"notices":[...]}'` (CS-18): how many people each material notice version asks again, before the list is saved; `consent` apply kind: `notices` per property and `maxAgeDays` on a region.
- List envelope (DX-87): `<resource> list`, `--all` and the lookups that read a list send `Accept: application/vnd.bivrotha.list+json`, so a list prints as `{items, total, nextCursor}` (the default page is 100; `--limit` still wins).
- Config kind `org` (`org.contacts`): the org's notice contacts (technical, billing, security, privacy; up to 10 emails each) kept as code. A category left out is declared empty and falls back to the org owners.
- `bivrotha limits rates`: the edge's rate-limit buckets (scope, rate, burst, what each counts) from `GET /v1/limits`; no login needed.
- Resources `webhook-endpoints` (`webhooks create|list|get|update|delete|test|deliveries|event-names`),
  `service-accounts` (`token <id> --name ci --expires-days 30`), `roles`, `hostnames` (`verify`),
  `alert-channels` (`deliveries`), `monitors` (`alerts`), `reports` (`run`, `share`, `unshare`),
  `dashboards` (`share`, `unshare`), and the read-only `usage` and `data-health`.
- `requests get <requestId>` (exit 4 when unknown) and `requests list [--status] [--source] [--since]
  [--limit]`; `audit list`, `audit tail` (polls every 2 s) and `audit export --from --to --out`
  (NDJSON with a chain proof).
- Windows: tokens are encrypted with DPAPI in `%APPDATA%\bivrotha\credentials.dpapi.json`; a plain
  `credentials.json` and `~/.config/bivrotha` are migrated on the first run. `whoami` shows
  `tokenStore` and `configDir`; `doctor` has a `storage` check that warns about a plain-file token.
- `BIVROTHA_API_TOKEN` is read as a deprecated alias of `BIVROTHA_TOKEN` by every command and by the
  MCP server (order: `BIVROTHA_TOKEN`, `BIVROTHA_API_TOKEN`, `NET_API_TOKEN`), with a warning on stderr.
- `bivrotha profile alias --file pairs.ndjson|pairs.csv [--dry-run]`: joins many anonymous-id/account pairs, 1000 per request, and prints the counts per status and the pairs that were refused.
- `generate --live`: read the tracking plan from the registry with the stored login, org and
  `--property` / `--env`; the schema directory is optional with it.
- `generate --format ts-augment` (also `--format ts --augment`): `bivrotha-events.d.ts` with the
  `Events` type and a `declare module` block per `--register` package (default `@bivrotha/sdk`),
  so `track()` is typed with no type parameter. `--no-register` writes only the type.
- `generate --validators` (`events.validators.ts`, JSON Schemas for the browser SDK's
  `validate: "warn"`) and `generate --format zod`.
- `generate --check --call analytics.track,trackEvent` and `codegen.calls` in `./bivrotha.yaml`
  for wrapper functions; prints `checked N call sites in M files` and exits 1 when N is 0.
- `generate flags (--live | <config.yaml>) --out <dir>`: `flags.ts` with the `FlagKey` union and
  each flag's variant and value types.
- `generate --out <file>`: a path with an extension is the output file itself.
- `auth token [--profile p] [--json]`: print the stored token (`--json`: `apiUrl`, `org`,
  `token`) so other tools reuse the login.
- `bivrotha config validate` (offline: schema, kind rules, secrets, references; `file:line:col`, exit 5) and
  `bivrotha config fmt [--check] [--write]`; `plan` and `apply` validate first.
- YAML anchors, aliases and merge keys (`<<: *a`); tags and multiple documents are rejected with line and column.
- `include` of other files and globs (`config/*.yaml`, `schemas/*.schema.json`); duplicate items across files are an
  error naming both; `plan` shows the file of each item; `--target-file`, `--allow-outside`, `export --split <dir>`.
- `plan --on-drift adopt --write` patches only the changed lines of the file the value came from, comments kept.
- `promote` runs on the kind adapters: field-level diff, `--dry-run`, `--kinds`, `--json`, `--markdown`,
  `--detailed-exitcode`, `--confirm-env prod`, environment-specific fields kept.
- `catalog-feeds rotate-token <id>` and `catalog-feeds run <id> --full true`.

### Changed

- Without a terminal, `apply` defaults to `--on-drift fail` (a terminal still defaults to `overwrite`): a resource edited outside config stops the run and is named, with the two ways out. Pass `--on-drift overwrite` to keep the old behavior in a script.
- A `bvk_` or `bvp_` value as the management token (`--token`, `BIVROTHA_TOKEN`) exits with `not_a_management_token` and a message that never holds the token.
- `profile get --keys` is documented as globs over `<section>.<key>` (`interest.fashion/*,trait.plan`); the `dev edge` fixtures use `affinity:` feature keys.
- `generate --registry <url>` accepts registry rows as well as bare schemas, and sends the login's
  token when the URL is on the login's own API host.
- `generate` prints `wrote <file> (N events)` (was `N schemas`).
- `promote` copies the property-scoped kinds (eventPolicy, sdkConfig, consent, flags); the org-wide kinds it listed
  before are shared by every property, so they are reported and not copied.
- `catalog-feeds update <id>` now sends PATCH: the feed keeps its id and hook token. `catalogFeeds` in a config file updates in place (a changed `url` is still a new feed) and takes `fieldMap` and delta urls (`{lastRunAt}`).

### Fixed

- `apply --help` said "Exit 3: approval needed"; the code is 7. A test builds the exit-code table from
  `EXIT` and checks the help, the README and the config-as-code page against it.
- `action/action.yml` (schema check) pasted its inputs into the shell; they now go through `env:`.
  The action is deprecated: use `bivrotha-dev/bivrotha-action` with `mode: schema-check`. The `action`
  folder leaves the package in the next minor.
- `catalog-feeds run <id> --full true` ignored the value of `--full`.

### Migration

- Scripts that run `apply` without a terminal and want the old behaviour pass `--on-drift overwrite`.
- The management token must be a management token: a `bvk_` or `bvp_` value is now refused with `not_a_management_token`.
- `generate` now prints `wrote <file> (N events)`; update anything that parses the old text.

## [0.4.0] - 2026-12-18

### Added

- `bivrotha lookalike` (config, seeds, query, index, rebuild, backtests); see docs/lookalikes.md.
- `bivrotha aspects list|search|show|relations|domains` and `aspects override set|clear <key>`
  (`--disabled`, `--label`, `--purposes`, `--explicit-consent`).
- `bivrotha lookalike score --seed <id>` (edge `POST /v1/lookalike/score`); bare `bivrotha lookalike --flags` runs a query.
- `--all` on every `list` follows `nextCursor` (keeps `--sort`), streaming items in json/yaml/csv;
  `--sort`, `--limit`, `--cursor`, `--search` on every list.
- Clear messages for `402 plan_upgrade_required` (names the required plan) and `invalid_cursor`.

### Fixed

- `aspects list --search/--domain` flags were not sent.

## [0.3.0] - 2026-12-18

### Changed

- Version aligned to 0.3.0 with every other Bivrotha SDK.

## [0.2.0] - 2026-12-17

### Added

- `preferences get|history|set|clear <subject>`: stored preferences and who or what set each value.
- Resources for every config kind: `catalogs` (recommendation catalogs; `catalog` now means these,
  the audience template catalog is `audience-catalog`), `catalog-items`, `recommendation-slots`,
  `catalog-feeds` (`run <id>`), `computed-traits`, `warehouse-exports`, `sdk-config`, `handoff`,
  `experiments` (create/get/update/delete next to `results|start|stop`), `consent-purposes`,
  `consent-subject`. `flags create|update|delete` go to the API (they printed usage before).
- `webhooks relay create|list|delete` and `webhooks listen --relay [--relay-id id]`: a hosted relay
  URL production destinations (`webhook.cli_relay`) can reach, streamed to localhost.
- `--output json|yaml|csv` (and `-o`) on `doctor`, `events tail`, `webhooks listen` and `init`.

### Fixed

- `webhooks listen` decoded each chunk separately, corrupting multibyte characters split across
  chunks (and failing the signature check).
- `--key`, `--conversion`, `--segments` and `--after` take values (`query content` ignored them).

- `consent set` sends grant/deny; `consent revoke --erase`; `audience members --purpose/--cursor`.
- `query json` and `query breakdown` replace the removed `/analytics/sql`.
- `recommend` sends the one recommend body; `--catalog` is a catalog name.
- Config as code: every resource kind, JSON Schema, secret refs, env overlays, state, drift and locks.
