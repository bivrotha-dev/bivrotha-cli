import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Fetch } from "./http.ts";
import { COMMAND_SINCE } from "./since.ts";

/** Kept equal to package.json by meta.test.ts. */
export const VERSION = "0.5.0";

/** Command tree for help and shell completion (CLI-16). */
export const COMMANDS: Record<string, string[]> = {
  api: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  login: [],
  logout: [],
  whoami: [],
  use: ["org", "property", "profile", "key"],
  env: ["list", "set", "rm"],
  init: [],
  doctor: [],
  events: ["send", "tail", "last", "list", "get", "replay", "import"],
  profile: ["get", "changes", "alias"],
  recommend: [],
  lookalike: ["config", "seeds", "query", "backtest", "budget", "url-map"],
  consent: ["get", "set", "revoke", "tombstone"],
  preferences: ["get", "history", "set", "clear", "list", "update", "delete"],
  experiments: ["list", "get", "create", "update", "delete", "results", "start", "stop"],
  audience: ["members", "history", "size"],
  attribution: ["touch-types", "settings", "codes"],
  conversions: ["get", "set", "reset"],
  dimensions: ["list", "set", "backfill"],
  query: [
    "series",
    "funnel",
    "retention",
    "paths",
    "active",
    "breakdown",
    "content",
    "attribution",
    "attribution-paths",
    "events",
    "attributes",
    "explain",
    "subscriptions",
    "time-to-convert",
    "search-gaps",
    "json",
  ],
  plan: [],
  apply: [],
  export: [],
  pull: [],
  promote: [],
  generate: [],
  schema: ["validate", "import", "compat"],
  import: ["segment", "rudderstack", "amplitude", "mixpanel", "posthog", "ga4"],
  dev: [],
  webhooks: ["listen", "verify", "sign", "trigger", "relay"],
  completion: ["bash", "zsh", "fish", "powershell"],
  alias: ["list", "set", "rm"],
  quickstart: [],
  status: ["show", "incidents", "maintenance", "impact"],
  open: [],
  where: [],
  diff: [],
  switch: ["org", "property", "profile", "key"],
  tail: [],
  send: [],
  version: [],
  help: [],
};

export const GLOBAL_FLAGS = [
  "--json",
  "--output",
  "--quiet",
  "--no-color",
  "--dry-run",
  "--token",
  "--profile",
  "--env",
  "--env-space",
  "--org",
  "--property",
  "--api",
  "--edge",
  "--help",
  "--version",
];

/** What a release name reads as: "unreleased" is the next one. */
const releaseName = (v: string): string => (v === "unreleased" ? "the next release" : v);

/**
 * DX-101: the release that added a command ("events"), a sub-command ("events send"), a resource
 * or a global flag ("--json"), from since.ts. Undefined for a name the CLI does not know.
 */
export const sinceOf = (name: string): string | undefined => COMMAND_SINCE[name];

/**
 * The line `bivrotha help <command>` and `bivrotha <command> --help` end with: the release of the
 * command, then the sub-commands that are newer than it. Empty for a topic that is not a command.
 */
export function sinceLine(topic: string | undefined): string {
  const v = topic ? sinceOf(topic) : undefined;
  if (!topic || !v) return "";
  const newer = Object.keys(COMMAND_SINCE)
    .filter((k) => k.startsWith(`${topic} `) && COMMAND_SINCE[k] !== v)
    .map((k) => `${k.slice(topic.length + 1)} (${releaseName(COMMAND_SINCE[k] ?? v)})`);
  const tail = newer.length ? `. Newer sub-commands: ${newer.join(", ")}` : "";
  return `Since: @bivrotha/cli ${releaseName(v)}${tail}.`;
}

export function completion(
  shell: string,
  resources: string[],
  /** The command tree; command files may add to it (Command.complete). */
  commands: Record<string, string[]> = COMMANDS,
): string {
  const top = [...new Set([...Object.keys(commands), ...resources])].sort();
  const subs = (c: string) =>
    commands[c] ?? (resources.includes(c) ? ["list", "get", "create", "update", "delete"] : []);
  if (shell === "bash")
    return `# bivrotha bash completion. Add to ~/.bashrc: source <(bivrotha completion bash)
_bivrotha() {
  local cur=\${COMP_WORDS[COMP_CWORD]}
  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=($(compgen -W "${top.join(" ")}" -- "$cur")); return
  fi
  if [[ "$cur" == -* ]]; then COMPREPLY=($(compgen -W "${GLOBAL_FLAGS.join(" ")}" -- "$cur")); return; fi
  case "\${COMP_WORDS[1]}" in
${top
  .filter((c) => subs(c).length)
  .map((c) => `    ${c}) COMPREPLY=($(compgen -W "${subs(c).join(" ")}" -- "$cur"));;`)
  .join("\n")}
  esac
}
complete -F _bivrotha bivrotha bv net
`;
  if (shell === "zsh")
    return `#compdef bivrotha bv net
# bivrotha zsh completion. Add to ~/.zshrc: source <(bivrotha completion zsh)
_bivrotha() {
  if (( CURRENT == 2 )); then
    compadd -- ${top.join(" ")}
  elif [[ "$PREFIX" == -* ]]; then
    compadd -- ${GLOBAL_FLAGS.join(" ")}
  else
    case "$words[2]" in
${top
  .filter((c) => subs(c).length)
  .map((c) => `      ${c}) compadd -- ${subs(c).join(" ")};;`)
  .join("\n")}
    esac
  fi
}
compdef _bivrotha bivrotha bv net
`;
  if (shell === "fish")
    return `# bivrotha fish completion: bivrotha completion fish > ~/.config/fish/completions/bivrotha.fish
${["bivrotha", "bv"].map((b) => `complete -c ${b} -f -n "__fish_use_subcommand" -a "${top.join(" ")}"`).join("\n")}
${top
  .filter((c) => subs(c).length)
  .flatMap((c) =>
    ["bivrotha", "bv"].map(
      (b) => `complete -c ${b} -f -n "__fish_seen_subcommand_from ${c}" -a "${subs(c).join(" ")}"`,
    ),
  )
  .join("\n")}
`;
  if (shell === "powershell" || shell === "pwsh")
    return `# bivrotha PowerShell completion. Add to $PROFILE: bivrotha completion powershell | Out-String | Invoke-Expression
$bivrothaTop = @(${top.map((c) => `'${c}'`).join(",")})
$bivrothaSubs = @{
${top
  .filter((c) => subs(c).length)
  .map(
    (c) =>
      `  '${c}' = @(${subs(c)
        .map((x) => `'${x}'`)
        .join(",")})`,
  )
  .join("\n")}
}
$bivrothaFlags = @(${GLOBAL_FLAGS.map((f) => `'${f}'`).join(",")})
Register-ArgumentCompleter -Native -CommandName bivrotha,bv,net -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $words = @($commandAst.CommandElements | ForEach-Object { $_.ToString() })
  $done = if ($wordToComplete -eq '') { $words.Count } else { $words.Count - 1 }
  $pool = if ($wordToComplete -like '-*') { $bivrothaFlags }
    elseif ($done -le 1) { $bivrothaTop }
    elseif ($bivrothaSubs.ContainsKey($words[1])) { $bivrothaSubs[$words[1]] }
    else { @() }
  $pool | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
  }
}
`;
  throw new Error("completion: bash, zsh, fish or powershell");
}

/** true when b is a newer semver than a (pre-releases ignored). */
export function newer(a: string, b: string): boolean {
  const p = (v: string) => v.split("-")[0]?.split(".").map(Number) ?? [];
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if ((y[i] ?? 0) !== (x[i] ?? 0)) return (y[i] ?? 0) > (x[i] ?? 0);
  return false;
}

const DAY = 86_400_000;

/**
 * Update notice (CLI-16): at most one registry check a day, only on a terminal, never in CI,
 * never blocking more than 1.5s. Returns the line to print, if any.
 */
export async function updateNotice(
  dir: string,
  env: Record<string, string | undefined>,
  f: Fetch,
  now = Date.now(),
): Promise<string | undefined> {
  if (env.CI || env.BIVROTHA_NO_UPDATE_NOTIFIER || env.NO_UPDATE_NOTIFIER) return undefined;
  const file = join(dir, "update-check.json");
  let state: { checkedAt?: number; latest?: string } = {};
  try {
    if (existsSync(file)) state = JSON.parse(readFileSync(file, "utf8")) as typeof state;
  } catch {
    state = {};
  }
  if (!state.checkedAt || now - state.checkedAt > DAY) {
    try {
      const r = await Promise.race([
        f("https://registry.npmjs.org/@bivrotha/cli/latest", {
          headers: { accept: "application/json" },
        }),
        new Promise<undefined>((res) => setTimeout(() => res(undefined), 1500)),
      ]);
      if (r?.ok) state.latest = String(((await r.json()) as { version?: string }).version ?? "");
      state.checkedAt = now;
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify(state));
    } catch {
      return undefined;
    }
  }
  return state.latest && newer(VERSION, state.latest)
    ? `A new bivrotha CLI is available: ${VERSION} -> ${state.latest}. npm i -g @bivrotha/cli`
    : undefined;
}
