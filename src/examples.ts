import type { Resource } from "./resources/_types.ts";

/**
 * `bivrotha <command> --help` ends with these (CLI help, DX). One entry for every command of the
 * tree in meta.ts (examples.test.ts checks it); a resource gets its own from `resourceExamples`.
 */
export const EXAMPLES: Record<string, string[]> = {
  api: ["bv api GET /properties", `bv api POST /audiences --data '{"name":"vip"}'`],
  login: [
    "bv login",
    "bv login --profile staging --api https://api.staging.example.com",
    "echo $TOKEN | bv login --with-token",
  ],
  logout: ["bv logout", "bv logout --profile staging --forget"],
  whoami: ["bv whoami", "bv whoami --json"],
  use: ["bv use org org_123", "bv use property prp_456", "bv switch profile staging"],
  env: ["bv env set dev prp_dev", "bv env list", "bv events send page_view --env dev"],
  init: ["bv init", "bv init --property prp_456 --no-install", "bv init --env dev"],
  doctor: [
    "bv doctor",
    "bv doctor --url https://www.example.com --strict",
    "bv doctor --json --format github",
  ],
  events: [
    "bv events send page_view --subject user_1",
    "bv events last 5",
    "bv events tail --name purchase",
    "bv events get <eventId>",
  ],
  profile: [
    "bv profile user_1",
    "bv profile get user_1",
    "bv profile changes",
    "bv profile alias anon_9 user_1",
  ],
  recommend: ["bv recommend user_1 --slot home", "bv recommend settings get"],
  lookalike: ["bv lookalike config", "bv lookalike config set --preset balanced"],
  consent: [
    "bv consent get user_1",
    "bv consent set user_1 --purpose analytics",
    "bv consent revoke user_1 --purpose advertising",
  ],
  preferences: [
    "bv preferences get user_1",
    `bv preferences set user_1 --data '{"newsletter":true}'`,
  ],
  experiments: [
    "bv experiments list --property prp_456",
    "bv experiments start <id>",
    "bv experiments results <id> --by country",
    "bv experiments stop <id> --ship variant_b",
  ],
  audience: [
    "bv audience size vip",
    "bv audience members <audienceId> --limit 20",
    "bv audience history <audienceId> --days 30",
  ],
  attribution: [
    "bv attribution settings get",
    "bv attribution touch-types list",
    "bv attribution codes list",
    "bv attribution codes import codes.csv",
  ],
  conversions: [
    "bv conversions get --property prp_456",
    "bv conversions set purchase=value signup --primary purchase --property prp_456",
    "bv conversions reset --property prp_456",
  ],
  dimensions: [
    "bv dimensions list",
    "bv dimensions set plan@purchase country",
    "bv dimensions backfill plan@purchase --from 30d",
  ],
  query: [
    "bv query series purchase --from 7d",
    "bv query funnel signup,activate,purchase",
    "bv query retention --from 2026-12-01",
  ],
  plan: [
    "bv plan bivrotha.yaml",
    "bv plan bivrotha.yaml --property prp_456",
    "bv plan bivrotha.yaml --env prod --detailed-exitcode",
    "bv plan bivrotha.yaml --target flags --json",
  ],
  apply: [
    "bv apply bivrotha.yaml --dry-run",
    "bv apply bivrotha.yaml --env prod --yes",
    "bv apply bivrotha.yaml --prune --target audiences/vip",
  ],
  export: [
    "bv export --out bivrotha.yaml",
    "bv export --split config --kinds flags,audiences",
    "bv export --property prp_456 --out web.yaml",
    "bv export --check --out bivrotha.yaml",
  ],
  pull: ["bv pull --out bivrotha.yaml"],
  promote: ["bv promote dev prod --dry-run", "bv promote dev prod --yes --confirm-env prod"],
  generate: [
    "bv generate schemas --out src/generated --format ts",
    "bv generate --live --out src/generated",
  ],
  schema: ["bv schema validate schemas", "bv schema compat base/schemas schemas --format github"],
  import: ["bv import segment ./export.json --out config.json"],
  dev: ["bv dev --port 8787 --schemas schemas", "bv dev --config bivrotha.yaml"],
  webhooks: ["bv webhooks listen --forward-to http://localhost:3000/hook", "bv webhooks list"],
  completion: [
    "source <(bv completion bash)",
    "bv completion fish > ~/.config/fish/completions/bivrotha.fish",
    "bv completion powershell | Out-String | Invoke-Expression",
  ],
  alias: ['bv alias set ev "events tail --limit 20"', "bv alias list", "bv alias rm ev"],
  version: ["bv version", "bv --version"],
  help: ["bv help apply", "bv apply --help"],
  quickstart: ["bv quickstart", "bv quickstart --property prp_456 --no-install"],
  status: ["bv status", "bv status show", "bv status incidents --days 7"],
  open: ["bv open audience", "bv open destination d_1 --no-browser"],
  where: ["bv where audience", "bv where destination d_1"],
  diff: ["bv diff bivrotha.yaml", "bv diff bivrotha.yaml --env prod --detailed-exitcode"],
  switch: ["bv switch org org_123", "bv switch property prp_456"],
  tail: ["bv tail", "bv tail --name purchase"],
  send: ["bv send page_view --subject user_1"],
};

/** Examples of a management resource (`bv <name> ...`), from the verbs it has. */
export function resourceExamples(r: Resource): string[] {
  const out: string[] = [];
  const has = (v: string) => (r.verbs as string[]).includes(v);
  if (has("list")) out.push(`bv ${r.name} ls`, `bv ${r.name} ls --all --output csv`);
  if (has("get")) out.push(`bv ${r.name} get <id>`);
  if (has("create")) out.push(`bv ${r.name} new --file ${r.name}.yaml`);
  if (has("update")) out.push(`bv ${r.name} edit <id> --data '{"name":"renamed"}'`);
  if (has("delete")) out.push(`bv ${r.name} rm <id>`);
  return out;
}

export const examplesText = (lines: string[]): string =>
  lines.length ? `Examples:\n${lines.map((l) => `  ${l}`).join("\n")}` : "";
