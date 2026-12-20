/**
 * The config file's JSON Schema without the resource kinds: the header, the shared `$defs` and the
 * keys that are not kinds. scripts/gen-index.mjs adds each kind file's `schema` under `properties`
 * and writes schema/config.v1.json (and the copy the app serves).
 */
export const base = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://bivrotha.com/schemas/config.v1.json",
  title: "Bivrotha config as code",
  description:
    "The file `bivrotha plan` / `bivrotha apply` manage (`net` is the deprecated alias). Each top-level key is a resource kind; kinds you leave out are not touched. Add `# yaml-language-server: $schema=https://bivrotha.com/schemas/config.v1.json` as the first line for completion in editors.",
  type: "object",
  additionalProperties: false,
  patternProperties: {
    "^x-": {
      description:
        "Free keys for anchors: `x-flag: &flag {enabled: true}`, then `<<: *flag` under an item. Ignored by plan and apply.",
    },
  },
  $defs: {
    secretRef: {
      type: "string",
      pattern: "^\\$\\{(env|file|vault):[^}]+\\}$",
      description:
        "Secrets are never inline: ${env:NAME}, ${file:./path} (relative to the config file) or ${vault:kv/data/path#field} (VAULT_ADDR, VAULT_TOKEN).",
    },
    propertyRef: {
      type: "string",
      minLength: 1,
      description: "A property by uuid, by name, or by one of its verified domains.",
    },
    name: {
      type: "string",
      minLength: 1,
      maxLength: 300,
    },
    purpose: {
      description:
        "A consent purpose in any accepted spelling: the short name (analytics), an alias (personalisation, necessary, ads, marketing, ...); functional is refused (ambiguous_purpose) or the proto name in either case (PURPOSE_ANALYTICS, purpose_analytics). Hyphens are accepted for underscores. The server normalizes to the short name.",
      type: "string",
      pattern:
        "^(?:PURPOSE_[A-Z_-]+|(?:purpose_)?(?:personalization|analytics|advertising|recommendations|measurement|research|security|clean[_-]room|personalisation|personalize|necessary|ads|marketing|recommendation|cleanroom))$",
    },
    overlay: {
      type: "object",
      description:
        "Same shape as the file; lists merge by item identity, maps deep-merge, `$delete: true` drops an item.",
      additionalProperties: true,
    },
    json: {
      type: "object",
      additionalProperties: true,
    },
  },
  properties: {
    $schema: {
      type: "string",
    },
    version: {
      const: 1,
    },
    include: {
      type: "array",
      maxItems: 200,
      items: {
        type: "string",
      },
      description:
        "Files or globs (`*`, `?`, `**`) of more config files, relative to this file: .yaml/.yml/.json files in the same shape (they may include more, up to 5 levels deep) and `*.schema.json` event schemas (one `schemas` item each, named by its title). An item may be defined in one file only. Paths may not leave the root directory unless `--allow-outside` is given.",
    },
    defaults: {
      type: "object",
      additionalProperties: true,
      description:
        "A place for YAML anchors that items reuse (`defaults: &d {purposes: [analytics]}`, then `<<: *d`). Ignored by plan and apply.",
    },
    variables: {
      type: "object",
      description:
        "Referenced as ${var:name}; overridden by environments.<env>.variables and --var name=value. ${var:env} is the --env name.",
      additionalProperties: {
        type: ["string", "number", "boolean", "array", "object"],
      },
    },
    environments: {
      type: "object",
      description:
        "Overlays chosen with --env <name>; a sibling file <config>.<env>.yaml is merged after this block.",
      additionalProperties: {
        $ref: "#/$defs/overlay",
      },
    },
    orgs: {
      type: "object",
      description:
        "Per-org variables for one file applied to the child orgs of an org group (`bivrotha apply <file> --org-group <parentId>` or `--orgs <id,id>`), keyed by the org's id or its name. A block's variables merge over `variables` and the environment's, like an environment overlay; `--var` still wins. A run for an org with no block uses the base variables.",
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        properties: {
          variables: {
            type: "object",
            additionalProperties: {
              type: ["string", "number", "boolean", "array", "object"],
            },
          },
        },
      },
    },
    codegen: {
      type: "object",
      description: "Settings of `bivrotha generate`; not a resource, plan and apply ignore it.",
      additionalProperties: false,
      properties: {
        calls: {
          type: "array",
          description:
            "Wrapper functions `generate --check` scans besides track, capture and logEvent, e.g. analytics.track, trackEvent. Same as --call.",
          items: {
            type: "string",
            minLength: 1,
          },
        },
      },
    },
  },
};
