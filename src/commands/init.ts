import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError, EXIT, has, str } from "../args.ts";
import type { Command } from "../command.ts";
import { readConfig, writeConfig } from "../ctx.ts";
import { client, envelope } from "../http.ts";
import { explicitMode, render } from "../output.ts";
import type { Env } from "./env.ts";

export type Framework =
  | "next"
  | "react"
  | "vue"
  | "svelte"
  | "node"
  | "react-native"
  | "python"
  | "go"
  | "ruby"
  | "php"
  | "swift"
  | "kotlin"
  | "java"
  | "flutter"
  | "unity"
  | "dotnet"
  | "html";

export interface Detected {
  framework: Framework;
  /** Package to install, or undefined when the SDK is a script tag. */
  pkg?: string;
  install?: [string, string[]];
  envFile: string;
  /** Prefix for variables the browser may read. */
  publicPrefix: string;
}

const pm = (dir: string): string =>
  existsSync(join(dir, "pnpm-lock.yaml"))
    ? "pnpm"
    : existsSync(join(dir, "yarn.lock"))
      ? "yarn"
      : existsSync(join(dir, "bun.lockb"))
        ? "bun"
        : "npm";

/** Look at the project files, not the network (CLI-3). */
export function detect(dir: string): Detected {
  const has = (f: string) => existsSync(join(dir, f));
  if (has("package.json")) {
    const p = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...p.dependencies, ...p.devDependencies };
    const m = pm(dir);
    const add = (pkg: string): [string, string[]] => [m, [m === "npm" ? "install" : "add", pkg]];
    if (deps["react-native"])
      return {
        framework: "react-native",
        pkg: "@bivrotha/react-native",
        install: add("@bivrotha/react-native"),
        envFile: ".env",
        publicPrefix: "",
      };
    if (deps.next)
      return {
        framework: "next",
        pkg: "@bivrotha/sdk",
        install: add("@bivrotha/sdk"),
        envFile: ".env.local",
        publicPrefix: "NEXT_PUBLIC_",
      };
    if (deps.vue || deps.nuxt)
      return {
        framework: "vue",
        pkg: "@bivrotha/sdk",
        install: add("@bivrotha/sdk"),
        envFile: ".env",
        publicPrefix: "VITE_",
      };
    if (deps.svelte || deps["@sveltejs/kit"])
      return {
        framework: "svelte",
        pkg: "@bivrotha/sdk",
        install: add("@bivrotha/sdk"),
        envFile: ".env",
        publicPrefix: "PUBLIC_",
      };
    if (deps.react)
      return {
        framework: "react",
        pkg: "@bivrotha/sdk",
        install: add("@bivrotha/sdk"),
        envFile: ".env",
        publicPrefix: deps.vite ? "VITE_" : "REACT_APP_",
      };
    return {
      framework: "node",
      pkg: "@bivrotha/node",
      install: add("@bivrotha/node"),
      envFile: ".env",
      publicPrefix: "",
    };
  }
  const native = (framework: Framework, pkg: string, install?: [string, string[]]): Detected => ({
    framework,
    pkg,
    ...(install ? { install } : {}),
    envFile: ".env",
    publicPrefix: "",
  });
  const files = readdirSync(dir);
  // Unity before dotnet: Unity projects also carry generated *.csproj files.
  if (has("ProjectSettings/ProjectVersion.txt"))
    return native("unity", "https://github.com/bivrotha-dev/bivrotha-unity.git");
  if (has("pubspec.yaml"))
    return native("flutter", "bivrotha", ["flutter", ["pub", "add", "bivrotha"]]);
  const swiftPkg = "https://github.com/bivrotha-dev/bivrotha-swift";
  if (has("Package.swift"))
    return native("swift", swiftPkg, [
      "swift",
      ["package", "add-dependency", swiftPkg, "--from", "0.4.0"],
    ]);
  if (files.some((f) => f.endsWith(".xcodeproj") || f.endsWith(".xcworkspace")))
    return native("swift", swiftPkg);
  if (files.some((f) => f.endsWith(".csproj") || f.endsWith(".sln")))
    return native("dotnet", "Bivrotha", ["dotnet", ["add", "package", "Bivrotha"]]);
  const gradle = ["build.gradle.kts", "build.gradle", "app/build.gradle.kts", "app/build.gradle"]
    .filter(has)
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("\n");
  if (gradle && /kotlin|com\.android/.test(gradle))
    return native("kotlin", "com.bivrotha:bivrotha-kotlin:0.4.0");
  if (gradle || has("pom.xml")) return native("java", "com.bivrotha:bivrotha:0.4.0");
  if (has("requirements.txt") || has("pyproject.toml"))
    return {
      framework: "python",
      pkg: "bivrotha",
      install: ["pip", ["install", "bivrotha"]],
      envFile: ".env",
      publicPrefix: "",
    };
  if (has("go.mod"))
    return {
      framework: "go",
      pkg: "github.com/bivrotha-dev/bivrotha-go",
      install: ["go", ["get", "github.com/bivrotha-dev/bivrotha-go"]],
      envFile: ".env",
      publicPrefix: "",
    };
  if (has("Gemfile"))
    return {
      framework: "ruby",
      pkg: "bivrotha",
      install: ["bundle", ["add", "bivrotha"]],
      envFile: ".env",
      publicPrefix: "",
    };
  if (has("composer.json"))
    return {
      framework: "php",
      pkg: "bivrotha/bivrotha",
      install: ["composer", ["require", "bivrotha/bivrotha"]],
      envFile: ".env",
      publicPrefix: "",
    };
  return { framework: "html", envFile: ".env", publicPrefix: "" };
}

/**
 * The variables a project of this kind reads at run time, out of those `init` writes to the env
 * file: browser frameworks read the public key under their public prefix, servers the property id
 * and the secret. Mobile, game and plain HTML projects take their key in code.
 */
export function envVars(d: Detected): { required: string[]; optional: string[] } {
  switch (d.framework) {
    case "next":
      return {
        required: [`${d.publicPrefix}BIVROTHA_PROPERTY_KEY`],
        // only when the server side of the app calls the edge too
        optional: ["BIVROTHA_PROPERTY_ID", "BIVROTHA_API_KEY", "BIVROTHA_EDGE_URL"],
      };
    case "react":
    case "vue":
    case "svelte":
      return { required: [`${d.publicPrefix}BIVROTHA_PROPERTY_KEY`], optional: [] };
    case "node":
    case "python":
    case "go":
    case "ruby":
    case "php":
    case "java":
    case "dotnet":
      return {
        required: ["BIVROTHA_PROPERTY_ID", "BIVROTHA_API_KEY"],
        optional: ["BIVROTHA_EDGE_URL"],
      };
    default:
      return { required: [], optional: [] };
  }
}

/** The snippet to paste (or that init writes to bivrotha.ts / bivrotha.html). */
export function snippet(d: Detected, edgeUrl: string): { file: string; code: string } {
  const pub = `${d.publicPrefix}BIVROTHA_PROPERTY_KEY`;
  switch (d.framework) {
    case "next":
    case "react":
    case "vue":
    case "svelte": {
      const env =
        d.publicPrefix === "NEXT_PUBLIC_" || d.publicPrefix === "REACT_APP_"
          ? `process.env.${pub}`
          : `import.meta.env.${pub}`;
      return {
        file: "bivrotha.ts",
        code: `import { init, track } from "@bivrotha/sdk";

// Call once on the client, after your consent banner reports the visitor's choice.
export function startBivrotha(consent: string[]) {
  init({ propertyKey: ${env}, consent, endpoint: "${edgeUrl}" });
  track("page_view", { path: location.pathname });
}
`,
      };
    }
    case "node":
      return {
        file: "bivrotha.mjs",
        code: `import { Bivrotha } from "@bivrotha/node";

export const bivrotha = new Bivrotha({
  baseUrl: process.env.BIVROTHA_EDGE_URL ?? "${edgeUrl}",
  propertyId: process.env.BIVROTHA_PROPERTY_ID,
  apiKey: process.env.BIVROTHA_API_KEY,
});
// const visitor = bivrotha.withConsent(["analytics"]); await visitor.track("signed_up", { plan: "free" });
`,
      };
    case "python":
      return {
        file: "bivrotha_client.py",
        code: `import os
from bivrotha import Bivrotha

bivrotha = Bivrotha(
    base_url=os.environ.get("BIVROTHA_EDGE_URL", "${edgeUrl}"),
    property_id=os.environ["BIVROTHA_PROPERTY_ID"],
    api_key=os.environ["BIVROTHA_API_KEY"],
)
`,
      };
    case "swift":
      return {
        file: "Bivrotha+Setup.swift",
        code: `import Bivrotha
import Foundation

// Add the package: ${d.pkg}. Set consent from your consent screen before tracking.
let bivrothaDir = FileManager.default
  .urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
  .appendingPathComponent("bivrotha")
let bvr = Bivrotha(propertyKey: "YOUR_PROPERTY_KEY", directory: bivrothaDir)
// await bvr.setConsent(.granted); await bvr.track("app_opened", [:])
`,
      };
    case "kotlin":
      return {
        file: "BivrothaSetup.kt",
        code: `import java.io.File
import net.bivrotha.*

// build.gradle.kts: implementation("${d.pkg}"). Calls do blocking I/O: run off the main thread.
fun startBivrotha(filesDir: File): Bivrotha {
    val bvr = Bivrotha("YOUR_PROPERTY_KEY", File(filesDir, "bivrotha"))
    // bvr.setConsent(Consent.GRANTED); bvr.track("app_opened", mapOf())
    return bvr
}
`,
      };
    case "java":
      return {
        file: "BivrothaSetup.java",
        code: `import com.bivrotha.Bivrotha;

// Gradle: implementation("${d.pkg}"). Nothing is sent before setConsent.
public final class BivrothaSetup {
  public static final Bivrotha BV = Bivrotha.builder()
      .baseUrl(System.getenv().getOrDefault("BIVROTHA_EDGE_URL", "${edgeUrl}"))
      .apiKey(System.getenv("BIVROTHA_API_KEY"))
      .propertyId(System.getenv("BIVROTHA_PROPERTY_ID"))
      .build();
}
`,
      };
    case "flutter":
      return {
        file: "lib/bivrotha_setup.dart",
        code: `import 'package:bivrotha/bivrotha.dart';

// Events wait in memory until setConsent(ConsentStatus.granted).
Future<Bivrotha> startBivrotha() async {
  final bvr = Bivrotha(propertyKey: 'YOUR_PROPERTY_KEY', storage: await FileStorage.appSupport());
  BivrothaLifecycle(bvr);
  return bvr;
}
`,
      };
    case "unity":
      return {
        file: "Assets/BivrothaSetup.md",
        code: `Window > Package Manager > + > Add package from git URL: ${d.pkg}
Add a BivrothaBehaviour to a GameObject in your first scene and set its Property Key.
Then: await BivrothaBehaviour.SetConsent(ConsentStatus.Granted);
      await BivrothaBehaviour.Track("level_start", new Dictionary<string, object>());
`,
      };
    case "dotnet":
      return {
        file: "BivrothaSetup.cs",
        code: `using Bivrotha;

// Nothing is sent until SetConsent.
public static class BivrothaSetup
{
    public static readonly BivrothaClient Client = new(new BivrothaOptions
    {
        BaseUrl = Environment.GetEnvironmentVariable("BIVROTHA_EDGE_URL") ?? "${edgeUrl}",
        ApiKey = Environment.GetEnvironmentVariable("BIVROTHA_API_KEY"),
        PropertyId = Environment.GetEnvironmentVariable("BIVROTHA_PROPERTY_ID"),
    });
}
`,
      };
    default:
      return {
        file: "bivrotha.html",
        code: `<!-- Paste before </head>. Replace the consent array with your banner's result. -->
<script type="module">
  import { init, track } from "https://cdn.jsdelivr.net/npm/@bivrotha/sdk@0.2/dist/full.js";
  init({ propertyKey: "YOUR_PROPERTY_KEY", consent: ["analytics"], endpoint: "${edgeUrl}" });
  track("page_view", { path: location.pathname });
</script>
`,
      };
  }
}

/** Upsert KEY=value lines without touching the rest of the file. */
export function mergeEnv(existing: string, vars: Record<string, string>): string {
  const lines = existing ? existing.replace(/\n?$/, "\n").split("\n").slice(0, -1) : [];
  const done = new Set<string>();
  const out = lines.map((l) => {
    const k = /^([A-Z0-9_]+)=/.exec(l)?.[1];
    if (k && k in vars) {
      done.add(k);
      return `${k}=${vars[k]}`;
    }
    return l;
  });
  for (const [k, v] of Object.entries(vars)) if (!done.has(k)) out.push(`${k}=${v}`);
  return `${out.join("\n")}\n`;
}

/**
 * `init [--property id] [--env dev] [--no-install] [--yes]`: zero to first event (CLI-3).
 * Detect, create a property and key, write the env file, install, write the snippet, send a test event.
 */
export async function init(
  e: Env,
  /** quickstart: told which test event was sent, and the client that may read its fate back */
  onSent?: (eventId: string, c: ReturnType<typeof client>) => void,
): Promise<number> {
  const a = e.args;
  const cwd = process.cwd();
  const d = detect(cwd);
  const ctx = e.ctx();
  const c = client(ctx, e.fetch);
  if (!ctx.org)
    throw new CliError(
      "pick an org first: bivrotha use org <id> (see bivrotha orgs list)",
      EXIT.USAGE,
    );
  const say = (s: string) => e.io.err(`${s}\n`);
  say(`Detected ${d.framework}${d.pkg ? ` (SDK ${d.pkg})` : ""}.`);

  let propertyId = str(a, "--property") ?? ctx.property;
  let publicKey = "";
  if (!propertyId) {
    const p = (await c.mgmt("POST", "properties", {
      body: { orgId: ctx.org, environment: str(a, "--env") ?? "dev" },
    })) as { id: string; publicKey?: string };
    propertyId = p.id;
    publicKey = p.publicKey ?? "";
    say(`Created property ${propertyId} (${str(a, "--env") ?? "dev"}).`);
  } else {
    const p = (await c.mgmt("GET", `properties/${propertyId}`)) as { publicKey?: string };
    publicKey = p.publicKey ?? "";
  }
  const key = (await c.mgmt("POST", "keys", { body: { orgId: ctx.org, propertyId } })) as {
    secret?: string;
    id?: string;
  };
  if (!key.secret) throw new CliError("key creation returned no secret");
  say(`Issued a server key (${key.id ?? "new"}).`);

  // Env file: secrets stay server-side; only the public key gets the browser prefix.
  const envPath = join(cwd, d.envFile);
  const vars: Record<string, string> = {
    BIVROTHA_PROPERTY_ID: propertyId,
    BIVROTHA_API_KEY: key.secret,
    BIVROTHA_EDGE_URL: ctx.edgeUrl,
    ...(publicKey ? { [`${d.publicPrefix}BIVROTHA_PROPERTY_KEY`]: publicKey } : {}),
  };
  writeFileSync(envPath, mergeEnv(existsSync(envPath) ? readFileSync(envPath, "utf8") : "", vars));
  say(`Wrote ${d.envFile}.`);
  const gi = join(cwd, ".gitignore");
  if (existsSync(gi) && !readFileSync(gi, "utf8").split("\n").includes(d.envFile)) {
    appendFileSync(gi, `\n${d.envFile}\n`);
    say(`Added ${d.envFile} to .gitignore.`);
  }

  // Remember the property and key for later commands.
  const cfg = readConfig(e.dir);
  const name = ctx.profileName;
  const prof = { ...(cfg.profiles[name] ?? {}), property: propertyId };
  const envName = str(a, "--env");
  if (envName) prof.environments = { ...prof.environments, [envName]: { property: propertyId } };
  cfg.profiles[name] = prof;
  writeConfig(e.dir, cfg);
  e.secrets.set(`key:${propertyId}`, key.secret);

  if (d.install && !has(a, "--no-install")) {
    const [cmd, args] = d.install;
    say(`Installing: ${cmd} ${args.join(" ")}`);
    const r = spawnSync(cmd, args, { stdio: "inherit", cwd });
    if (r.status !== 0) say(`Install failed; run it yourself: ${cmd} ${args.join(" ")}`);
  }
  const s = snippet(d, ctx.edgeUrl);
  const sp = join(cwd, s.file);
  if (existsSync(sp)) say(`${s.file} exists; not overwritten. Snippet:\n${s.code}`);
  else {
    writeFileSync(sp, s.code);
    say(`Wrote ${s.file}.`);
  }

  const ev = envelope("bivrotha_init", { framework: d.framework }, { test: true });
  const ec = client({ ...ctx, property: propertyId, apiKey: key.secret }, e.fetch);
  // --json / --output: the same summary on stdout for scripts (progress stays on stderr).
  const mode = explicitMode(a);
  const summary = (testEvent: string | null, error?: string) => {
    if (!mode) return;
    const r = {
      ok: !error,
      framework: d.framework,
      sdk: d.pkg ?? null,
      propertyId,
      keyId: key.id ?? null,
      envFile: d.envFile,
      snippet: s.file,
      testEventId: testEvent,
      ...(error ? { error } : {}),
    };
    e.io.out(render(mode === "csv" ? [r] : r, mode));
  };
  try {
    await ec.edge("POST", "v1/events", { body: ev });
    say(`Sent a test event (${ev.eventId}).`);
    onSent?.(ev.eventId, ec);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    say(`Test event failed: ${msg}`);
    summary(null, msg);
    return EXIT.ERROR;
  }
  summary(ev.eventId);
  say(
    `\nNext: wire ${s.file} into your app, then run \`bivrotha doctor\` and \`bivrotha events tail\`.`,
  );
  return EXIT.OK;
}

export const command: Command = { names: ["init"], run: (e) => init(e) };
