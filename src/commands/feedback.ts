import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { errorText, exitFor } from "../http.ts";

const KINDS = ["wrong", "missing", "unclear", "broken_example"];
const USAGE = `bivrotha feedback docs <page> -m <text> [--kind wrong|missing|unclear|broken_example]
                      [--sdk name] [--sdk-version x.y.z] [--request-id id] [--email address]
  Reports a problem with a docs page or a package (POST /api/v1/docs/feedback; needs no login and no
  GitHub account). <page> is a doc slug (quickstart, concepts/purposes), packages/<name> or a package
  name. The message is 10 to 4000 characters; --kind defaults to wrong. Prints the report id; follow
  it with GET /api/v1/docs/feedback/<id>. --email is optional, only used to answer, and cleared after
  90 days. At most 5 reports an hour from one address.`;

/** `feedback docs <page> -m <text>`: the public report route, so it works before `login`. */
export const command: Command = {
  names: ["feedback"],
  when: (a) => a.pos[1] === "docs",
  summary: "report a problem with a docs page: feedback docs <page> -m <text>",
  help: { feedback: USAGE },
  async run(e) {
    const page = e.args.pos[2];
    const message = (str(e.args, "-m") ?? str(e.args, "--message") ?? "").trim();
    if (!page || !message)
      throw usage(`bivrotha feedback docs <page> -m <text> [--kind ${KINDS.join("|")}]`);
    const kind = str(e.args, "--kind") ?? "wrong";
    if (!KINDS.includes(kind)) throw usage(`--kind is one of ${KINDS.join(", ")}`);
    const body: Record<string, string> = { page, kind, message };
    for (const [flag, key] of [
      ["--sdk", "sdk"],
      ["--sdk-version", "sdkVersion"],
      ["--request-id", "requestId"],
      ["--email", "email"],
    ] as const) {
      const v = str(e.args, flag);
      if (v) body[key] = v;
    }
    const url = `${e.ctx().apiUrl}/api/v1/docs/feedback`;
    let res: Awaited<ReturnType<typeof e.fetch>>;
    try {
      res = await e.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "bivrotha-cli" },
        body: JSON.stringify(body),
      });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new CliError(`POST ${url}: ${why}`, EXIT.UNAVAILABLE);
    }
    const text = await res.text();
    if (!res.ok) {
      throw new CliError(`POST ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
    }
    return JSON.parse(text) as unknown;
  },
};
