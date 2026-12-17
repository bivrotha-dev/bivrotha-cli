# @bivrotha/cli

Command-line tool for Bivrotha: event schemas in git, typed tracking code, tracking-plan import, and the whole workspace (properties, sources, destinations, audiences, schemas, transformations) as code with plan and apply.

```
npm install -g @bivrotha/cli
net --help
```

The binary is `net` ([K17](https://bivrotha.com/docs/known-issues#k17)); a rename to `bivrotha` is planned with `net` kept as an alias.

## Configuration

| Variable | Flag | Meaning |
|---|---|---|
| `NET_API_URL` | `--api` | `https://app.bivrotha.com` |
| `NET_API_TOKEN` | | Personal access token (`bvpat_...`) |
| `NET_ORG` | `--org` | Organization id |

## Commands

| Command | Does |
|---|---|
| `net schema validate <dir>` | Validates every `*.schema.json` (JSON Schema subset; `title` is the event name, optional `x-version`) |
| `net schema compat <old-dir> <new-dir>` | Exit 1 if a change needs a bigger version bump than declared (CI gate) |
| `net schema import <plan.json> --out <dir>` | Segment or RudderStack tracking plan to schema files, plus a report of what did not convert |
| `net generate <dir> --out <dir> [--format ts\|json-schema\|proto] [--registry <url>]` | Typed tracking code from schemas (or from a registry URL) |
| `net plan <config.yaml> [--prune]` | Diff the config against the live organization |
| `net apply <config.yaml> [--prune] [--yes]` | Apply the diff; idempotent; asks first unless `--yes` |
| `net import segment <export.json> [--out <config>] [--map slug=catalogId]` | Segment or RudderStack workspace export to a config file; dry-run report without `--out` |

## Config file

```yaml
properties:
  - name: web
    environment: prod
schemas:
  - name: signup
    eventName: signup
    jsonSchema: { type: object, properties: { plan: { type: string } }, required: [plan] }
audiences:
  - name: Pro signups
    purpose: analytics
    kMin: 50
    definition: { version: 2, root: { op: leaf, predicate: { type: event, name: signup, count: 1, window_days: 30 } } }
```

Every item needs a unique `name` within its kind; kinds are `properties`, `sources`, `destinations`, `audiences`, `schemas`, `transformations`. Destination secrets are compared by digest, never printed. `--prune` deletes live resources missing from the file.

## CI

A composite GitHub Action at `action/action.yml` validates schemas and fails on breaking changes without a major version bump:

```yaml
- uses: actions/checkout@v4
- uses: actions/checkout@v4
  with: { ref: ${{ github.base_ref }}, path: base }
- uses: bivrotha-dev/bivrotha-cli/action@main
  with: { schemas: schemas, base: base/schemas }
```

Exit codes: 0 success, 1 failure (validation, incompatible change, API error).

## Documentation

- [Quickstart](https://bivrotha.com/docs/quickstart)
- [AI agents guide](https://bivrotha.com/docs/ai-agents)
- [Management API reference](https://bivrotha.com/docs/management-api)
- [SDK matrix](https://bivrotha.com/docs/sdks)
- [Known issues](https://bivrotha.com/docs/known-issues)
- Changelog: https://bivrotha.com/docs/changelog

## License

Apache-2.0.

This repository is a read-only mirror of the package in the Bivrotha monorepo. Open issues here; changes land upstream and sync automatically.
