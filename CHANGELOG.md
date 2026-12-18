# Changelog

All notable changes to this SDK. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [semver](https://semver.org/) (see STABILITY.md).

## [Unreleased]

### Added

- `bivrotha lookalike` (config, seeds, query, index, rebuild, backtests); see docs/lookalikes.md.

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
