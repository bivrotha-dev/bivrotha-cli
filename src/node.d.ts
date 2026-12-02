// Minimal Node typings: avoids a @types/node dependency for the few APIs the CLI uses.
declare module "node:fs" {
  export function readFileSync(p: string, enc: "utf8"): string;
  export function writeFileSync(p: string, data: string): void;
  export function mkdirSync(p: string, o?: { recursive: boolean }): void;
  export function readdirSync(p: string): string[];
}
declare module "node:path" {
  export function join(...p: string[]): string;
}
declare const process: {
  argv: string[];
  exitCode: number | undefined;
  stdout: { write(s: string): void };
  stderr: { write(s: string): void };
};
declare function fetch(
  url: string,
): Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
