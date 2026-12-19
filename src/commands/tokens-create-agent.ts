import { type Args, CliError, EXIT, has, str } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";

export const CREATE_AGENT_HELP = `bivrotha tokens create-agent <name> [--property <id>] [--environment dev|staging|prod]
  [--redact pii] [--rpm 1..600] [--read-only] [--scopes keys:read,...] [--expires <days>]
  A token for an agent, narrower than yours: bound to one property you can manage and/or one
  environment, with personal data masked in every answer (--redact pii; exports are refused) and
  its own rate limit (default 120 a minute). The token is shown once.`;

/** The POST /agents/tokens body from the positional name, the flags and any --data. */
export function agentTokenBody(a: Args): Record<string, unknown> {
  const body: Record<string, unknown> = { ...readBody(a) };
  const name = a.pos[2] ?? str(a, "--name");
  if (name) body.name = name;
  if (!body.name) throw new CliError(`usage: ${CREATE_AGENT_HELP}`, EXIT.USAGE);
  const property = str(a, "--property");
  if (property) body.propertyId = property;
  const env = str(a, "--environment");
  if (env) {
    if (!["dev", "staging", "prod"].includes(env))
      throw new CliError("--environment must be dev, staging or prod", EXIT.USAGE);
    body.environment = env;
  }
  const redact = str(a, "--redact");
  if (redact) {
    if (redact !== "pii") throw new CliError("--redact must be pii", EXIT.USAGE);
    body.redact = redact;
  }
  const rpm = str(a, "--rpm");
  if (rpm !== undefined) {
    const n = Number(rpm);
    if (!Number.isInteger(n) || n < 1 || n > 600)
      throw new CliError("--rpm must be a whole number from 1 to 600", EXIT.USAGE);
    body.requestsPerMinute = n;
  }
  const scopes = str(a, "--scopes");
  if (scopes)
    body.scopes = scopes
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  const days = str(a, "--expires");
  if (days) body.expiresInDays = Number(days);
  if (has(a, "--read-only")) body.readOnly = true;
  return body;
}

/** `tokens create-agent`: POST /agents/tokens. Every other `tokens ...` is the tokens resource. */
export const command: Command = {
  names: ["tokens", "token"],
  when: (a) => a.pos[1] === "create-agent",
  run: (e) =>
    client(e.ctx(), e.fetch).mgmt("POST", "agents/tokens", { body: agentTokenBody(e.args) }),
  help: { tokens: CREATE_AGENT_HELP },
};
