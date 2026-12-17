# Changelog

All notable changes to this SDK. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [semver](https://semver.org/) (see STABILITY.md).

## [0.2.0] - 2026-12-17

### Added

- `consent set` sends grant/deny; `consent revoke --erase`; `audience members --purpose/--cursor`.
- `query json` and `query breakdown` replace the removed `/analytics/sql`.
- `recommend` sends the one recommend body; `--catalog` is a catalog name.
- Config as code: every resource kind, JSON Schema, secret refs, env overlays, state, drift and locks.
