import { writeFileSync } from "node:fs";
import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, errorText, exitFor } from "../http.ts";
import type { Env } from "./env.ts";

const USAGE = `bivrotha legal dpa download --version <YYYY-MM-DD> [--out file.pdf]
  The org's signed DPA of one version as a PDF: the text, your signature (signer, title, company,
  time, audit log entry and chain hash) and Bivrotha's counter-signature (GET /legal/dpa/<version>.pdf).
  --out defaults to dpa-<version>.pdf. Exits 4 when the org has not signed that version.
bivrotha legal compliance
  Which audits and penetration tests exist, are planned or are not planned, and where the security
  questionnaire can be downloaded (GET /legal/compliance; needs no login).
  The other \`legal\` verbs (dpa, subprocessors, assurance, transfer-impact) are the API resource.`;

const VERSION = /^\d{4}-\d{2}-\d{2}$/;

/** The `--version` value: `--version v`, `--version=v` or, as the flag has no declared value, the word after it. */
function versionOf(e: Env): string | undefined {
  const v = e.args.flags.get("--version");
  if (typeof v === "string") return v;
  return v === true ? e.args.pos[3] : undefined;
}

async function download(e: Env): Promise<unknown> {
  const version = versionOf(e) ?? e.args.pos[3];
  if (!version || !VERSION.test(version)) throw usage("legal dpa download --version <YYYY-MM-DD>");
  const ctx = e.ctx();
  if (!ctx.token)
    throw new CliError(
      "not logged in: run `bivrotha login`, pass --token, or set BIVROTHA_TOKEN",
      EXIT.AUTH,
    );
  // the client's JSON helpers would turn the bytes into text: read the raw response
  const c = client(ctx, e.fetch);
  const org = ctx.org ? `?orgId=${encodeURIComponent(ctx.org)}` : "";
  const url = `${ctx.apiUrl}/api/v1/legal/dpa/${version}.pdf${org}`;
  let res: Awaited<ReturnType<typeof c.fetch>>;
  try {
    res = await c.fetch(url, {
      headers: {
        authorization: `Bearer ${ctx.token}`,
        accept: "application/pdf",
        "user-agent": "bivrotha-cli",
      },
    });
  } catch (err) {
    throw new CliError(
      `GET ${url}: ${err instanceof Error ? err.message : String(err)}`,
      EXIT.UNAVAILABLE,
    );
  }
  if (!res.ok)
    throw new CliError(
      `GET ${url.split("?")[0]}: ${errorText(res.status, await res.text())}`,
      exitFor(res.status),
    );
  const file = str(e.args, "--out") ?? `dpa-${version}.pdf`;
  const bytes = new Uint8Array(await res.arrayBuffer());
  writeFileSync(file, bytes);
  return { version, file, bytes: bytes.length };
}

/** `legal dpa download` and `legal compliance`; every other `legal` word goes to the API resource. */
export const command: Command = {
  names: ["legal"],
  summary: "download the signed DPA as a PDF, read the compliance evidence",
  help: { legal: USAGE },
  when: (a) =>
    (a.pos[1] === "dpa" && a.pos[2] === "download") || (a.pos[1] === "compliance" && !a.pos[2]),
  async run(e) {
    if (e.args.pos[1] === "compliance") {
      const url = `${e.ctx().apiUrl}/api/v1/legal/compliance`;
      let res: Awaited<ReturnType<typeof e.fetch>>;
      try {
        res = await e.fetch(url, { headers: { "user-agent": "bivrotha-cli" } });
      } catch (err) {
        throw new CliError(
          `GET ${url}: ${err instanceof Error ? err.message : String(err)}`,
          EXIT.UNAVAILABLE,
        );
      }
      const text = await res.text();
      if (!res.ok)
        throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
      return JSON.parse(text) as unknown;
    }
    return download(e);
  },
};
