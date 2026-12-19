import { EXIT } from "../args.ts";
import type { Command } from "../command.ts";
import { VERSION } from "../meta.ts";

export const command: Command = {
  names: ["version"],
  run(e) {
    e.io.out(`${VERSION}\n`);
    return EXIT.OK;
  },
};
