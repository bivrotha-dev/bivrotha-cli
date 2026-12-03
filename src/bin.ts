#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { run } from "./cli.ts";

process.exitCode = await run(process.argv.slice(2), {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  // Only offered on a terminal; scripts must pass --yes.
  ...(process.stdin.isTTY && {
    confirm: async (q: string) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const a = await rl.question(`${q} [y/N] `);
      rl.close();
      return /^y(es)?$/i.test(a.trim());
    },
  }),
});
