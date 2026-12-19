import { readFileSync } from "node:fs";
import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha properties app-clients list [--property <id>]
bivrotha properties app-clients set <open|visitor_token|attested> [<platform>:<appId>[:<provider>[:<teamId>]]...] [--property <id>] [--credential=<key.json>] [--confirm-prod]
  The native apps registered on a property and what a public-key call with no Origin must prove.
  platform is ios, android or other; provider is ios_attest (teamId needed) or android_integrity
  (--credential is the service account key file, sealed and never shown again). \`set\` replaces the
  whole list. Example:
    bivrotha properties app-clients set visitor_token ios:com.example.app android:com.example.app`;

const MODES = ["open", "visitor_token", "attested"];
const PROVIDERS: Record<string, string> = { ios: "ios_attest", android: "android_integrity" };

/** `ios:com.example.app[:ios_attest[:TEAMID]]` -> one client of the PUT body. */
function parseClient(spec: string, credential: string | undefined): Record<string, unknown> {
  const [platform, appId, provider, teamId] = spec.split(":");
  if (!platform || !["ios", "android", "other"].includes(platform) || !appId)
    throw usage(`${spec}: expected <ios|android|other>:<appId>\n${USE}`);
  if (!provider) return { platform, appId };
  if (provider !== PROVIDERS[platform])
    throw usage(`${spec}: ${platform} apps are attested with ${PROVIDERS[platform] ?? "nothing"}`);
  return {
    platform,
    appId,
    attestation: {
      provider,
      ...(teamId ? { teamId } : {}),
      ...(provider === "android_integrity" && credential ? { credential } : {}),
    },
  };
}

/** `properties app-clients list|set` on GET/PUT /properties/{id}/app-clients; other `properties` words stay the resource. */
async function appClients(e: Env): Promise<unknown> {
  const a = e.args;
  const ctx = e.ctx();
  const sub = need(a, 2, USE);
  const id = str(a, "--property") ?? ctx.property;
  if (!id) throw usage(`${USE}\n  (no property: pass --property, or set BIVROTHA_PROPERTY_ID)`);
  const path = `properties/${encodeURIComponent(id)}/app-clients`;
  if (sub === "list" || sub === "ls") return client(ctx, e.fetch).mgmt("GET", path);
  if (sub !== "set") throw usage(USE);
  const mode = need(a, 3, USE);
  if (!MODES.includes(mode)) throw usage(`mode is one of ${MODES.join(", ")}\n${USE}`);
  if (!ctx.org)
    throw new CliError("an organization is needed: --org or `bivrotha login`", EXIT.USAGE);
  const file = str(a, "--credential");
  const credential = file ? readFileSync(file, "utf8") : undefined;
  const body = {
    orgId: ctx.org,
    mode,
    clients: a.pos.slice(4).map((s) => parseClient(s, credential)),
  };
  const confirm = a.flags.has("--confirm-prod");
  if (!confirm) return client(ctx, e.fetch).mgmt("PUT", path, { body });
  if (!ctx.token)
    throw new CliError("not logged in: run `bivrotha login` or pass --token", EXIT.AUTH);
  // client.mgmt sends no extra headers; a prod property needs x-confirm-environment: prod
  const r = await e.fetch(`${ctx.apiUrl}/api/v1/${path}?orgId=${encodeURIComponent(ctx.org)}`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${ctx.token}`,
      "content-type": "application/json",
      "user-agent": "bivrotha-cli",
      "x-confirm-environment": "prod",
    },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) {
    const code = r.status === 404 ? EXIT.NOT_FOUND : r.status === 401 ? EXIT.AUTH : EXIT.INVALID;
    throw new CliError(`PUT ${path}: ${r.status} ${text}`, code);
  }
  return text ? (JSON.parse(text) as unknown) : null;
}

export const command: Command = {
  names: ["properties", "property"],
  when: (a) => a.pos[1] === "app-clients",
  run: appClients,
  summary:
    "properties app-clients list|set  native apps and what their public-key calls must prove",
  help: { "app-clients": USE },
};
