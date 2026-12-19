import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha properties origins list [--property <id>]
bivrotha properties origins add <origin>... [--property <id>] [--confirm-prod]
bivrotha properties origins remove <origin>... [--property <id>] [--confirm-prod]
  Origins that are not websites: browser extensions (chrome-extension://<id>), desktop webviews
  (tauri://localhost, app://host), the literal \`native\` (apps send no Origin) and \`null\`
  (opaque origins, dev properties only). Websites go through domain verification instead.`;

/** `properties origins list|add|remove` on GET/PUT /properties/{id}/origins; other `properties` words stay the resource. */
async function origins(e: Env): Promise<unknown> {
  const a = e.args;
  const ctx = e.ctx();
  const sub = need(a, 2, USE);
  const id = str(a, "--property") ?? ctx.property;
  if (!id) throw usage(`${USE}\n  (no property: pass --property, or set BIVROTHA_PROPERTY_ID)`);
  const path = `properties/${encodeURIComponent(id)}/origins`;
  if (sub === "list" || sub === "ls") return client(ctx, e.fetch).mgmt("GET", path);
  if (sub !== "add" && sub !== "remove" && sub !== "rm") throw usage(USE);
  const list = a.pos.slice(3);
  if (!list.length) throw usage(USE);
  if (!ctx.org)
    throw new CliError("an organization is needed: --org or `bivrotha login`", EXIT.USAGE);
  const body = { orgId: ctx.org, [sub === "add" ? "add" : "remove"]: list };
  // client.mgmt sends no extra headers; a prod property needs x-confirm-environment: prod
  const confirm = a.flags.has("--confirm-prod");
  if (!confirm) return client(ctx, e.fetch).mgmt("PUT", path, { body });
  if (!ctx.token)
    throw new CliError("not logged in: run `bivrotha login` or pass --token", EXIT.AUTH);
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
  when: (a) => a.pos[1] === "origins",
  run: origins,
  summary: "properties origins list|add|remove  extension, desktop and native app origins",
  help: { origins: USE },
  complete: { properties: ["origins"] },
};
