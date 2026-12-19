import { CliError, EXIT, has } from "../args.ts";
import type { Command } from "../command.ts";
import { errorText, exitFor } from "../http.ts";

const USAGE = `bivrotha sdks [--published | --unpublished]
  Which SDKs and packages are published, and the install command that works today
  (GET /api/v1/sdks; needs no login). One row per package: the version in the repository, whether its
  registry serves a release (version and date) and the install hint: the registry's command once it
  is published, the git mirror's before. Checked every 6 hours.
  --published     only packages a registry serves
  --unpublished   only packages that are not on a registry yet (install from git)`;

interface SdkRow {
  id: string;
  package: string;
  repoVersion: string;
  published: boolean;
  publishedVersion: string | null;
  publishedAt: string | null;
  installHint: string;
}

/** `sdks [--published|--unpublished]`: what the registries serve, so it works before `login`. */
export const command: Command = {
  names: ["sdks"],
  summary: "which SDKs are published and how to install them [--published|--unpublished]",
  help: { sdks: USAGE },
  async run(e) {
    const url = `${e.ctx().apiUrl}/api/v1/sdks`;
    let res: Awaited<ReturnType<typeof e.fetch>>;
    try {
      res = await e.fetch(url, { headers: { "user-agent": "bivrotha-cli" } });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new CliError(`GET ${url}: ${why}`, EXIT.UNAVAILABLE);
    }
    const text = await res.text();
    if (!res.ok) {
      throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
    }
    const body = JSON.parse(text) as { checkedAt: string | null; sdks: SdkRow[] };
    const only = has(e.args, "--published")
      ? true
      : has(e.args, "--unpublished")
        ? false
        : undefined;
    return body.sdks
      .filter((s) => only === undefined || s.published === only)
      .map((s) => ({
        sdk: s.id,
        package: s.package,
        repo: s.repoVersion,
        published: s.published
          ? `${s.publishedVersion ?? "yes"} (${(s.publishedAt ?? "").slice(0, 10)})`
          : "git only",
        install: s.installHint,
      }));
  },
};
