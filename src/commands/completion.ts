import { EXIT, need } from "../args.ts";
import type { Command } from "../command.ts";
import { COMMANDS, completion } from "../meta.ts";
import { RESOURCES } from "../resources.ts";

export const command: Command = {
  names: ["completion"],
  run(e, all) {
    e.io.out(
      completion(
        need(e.args, 1, "bivrotha completion bash|zsh|fish|powershell"),
        RESOURCES.map((r) => r.name),
        // sub-commands a command file declares itself are completed with the built-in tree
        Object.assign({}, COMMANDS, ...all.map((c) => c.complete ?? {})),
      ),
    );
    return EXIT.OK;
  },
};
