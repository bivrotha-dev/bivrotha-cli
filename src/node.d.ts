// Minimal Node typings: avoids a @types/node dependency for the few APIs the CLI uses.
declare module "node:fs" {
  export function readFileSync(p: string, enc: "utf8"): string;
  export function writeFileSync(p: string, data: string): void;
  export function mkdirSync(p: string, o?: { recursive: boolean }): void;
  export function readdirSync(p: string): string[];
  export function existsSync(p: string): boolean;
  export function mkdtempSync(prefix: string): string;
}
declare module "node:os" {
  export function tmpdir(): string;
}
declare module "node:crypto" {
  export function createHash(alg: string): { update(s: string): { digest(enc: "hex"): string } };
}
declare module "node:path" {
  export function join(...p: string[]): string;
  export function dirname(p: string): string;
  export function resolve(...p: string[]): string;
}
declare module "node:readline/promises" {
  export function createInterface(o: { input: unknown; output: unknown }): {
    question(q: string): Promise<string>;
    close(): void;
  };
}
declare const process: {
  env: Record<string, string | undefined>;
  argv: string[];
  exitCode: number | undefined;
  stdin: { isTTY?: boolean };
  stdout: { write(s: string): void; isTTY?: boolean };
  stderr: { write(s: string): void };
};
declare function fetch(
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
