#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { run } from "./cli.ts";

const argv = process.argv.slice(2);
// `net` is the 0.1 binary name; it still works for one release (CLI-1).
if (/(^|[\\/])net(\.js)?$/.test(process.argv[1] ?? ""))
  process.stderr.write("warning: `net` is deprecated; the command is now `bivrotha` (or `bv`)\n");

const ask = async (q: string) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question(q);
  rl.close();
  return a;
};

/** Piped stdin, read only for `login --with-token`. */
async function readStdin(): Promise<string> {
  let s = "";
  const d = new TextDecoder();
  for await (const c of process.stdin as unknown as AsyncIterable<Uint8Array>)
    s += d.decode(c, { stream: true });
  return s;
}

process.exitCode = await run(
  argv,
  {
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    // Only offered on a terminal; scripts must pass --yes (CLI-10).
    ...(process.stdin.isTTY && {
      confirm: async (q: string) => /^y(es)?$/i.test((await ask(`${q} [y/N] `)).trim()),
      prompt: (q: string) => ask(q),
    }),
  },
  argv.includes("--with-token") && !process.stdin.isTTY ? { stdin: await readStdin() } : {},
);
