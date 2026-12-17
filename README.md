# Bivrotha CLI

Command-line tool for managing Bivrotha properties, schemas and destinations as code.

```
npm install -g @bivrotha/cli
```

## Config as code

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
    secret: ${env:STRIPE_WEBHOOK_SECRET}   # secrets only by reference
```

```
export BIVROTHA_API_URL=https://app.bivrotha.com BIVROTHA_API_TOKEN=... BIVROTHA_ORG=...
net plan bivrotha.yaml [--env prod] [--var k=v] [--detailed-exitcode] [--markdown plan.md]
net apply bivrotha.yaml --yes [--prune] [--on-drift overwrite|adopt|fail]
net approval request bivrotha.yaml        # when the org requires a second approver
net approval approve <id>
```

Kinds: properties, sources, destinations, audiences, schemas, transformations, flags, experiments, journeys, predictions, connectors, catalog, identityRules, warehouseConnections, warehouseModels, consent, sdkConfig, users, handoff. Environments overlay with `environments.<env>` or a sibling file `bivrotha.<env>.yaml`. Each apply records what it wrote, so the next plan flags dashboard edits as drift. The JSON Schema ships in this package at `schema/config.v1.json`. Exit codes: 0 ok, 1 error, 2 changes, 3 approval needed. GitHub Action: `bivrotha-dev/bivrotha-action@v1`.

Docs: https://bivrotha.com/docs

This repository is a read-only mirror of the SDK in the Bivrotha monorepo. Open issues here; changes land upstream and sync automatically.
