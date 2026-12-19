// Minimal Node typings: avoids a @types/node dependency for the few APIs the CLI uses.
declare module "node:fs" {
  export function readFileSync(p: string, enc: "utf8"): string;
  export function writeFileSync(p: string, data: string, o?: { mode?: number }): void;
  export function appendFileSync(p: string, data: string): void;
  export function mkdirSync(p: string, o?: { recursive: boolean; mode?: number }): void;
  export function readdirSync(p: string): string[];
  export function existsSync(p: string): boolean;
  export function chmodSync(p: string, mode: number): void;
  export function rmSync(p: string, o?: { force?: boolean }): void;
  export function statSync(p: string): {
    isDirectory(): boolean;
    isFile(): boolean;
    mtimeMs: number;
  };
  export function realpathSync(p: string): string;
  export function renameSync(from: string, to: string): void;
  export function watch(p: string, l: () => void): { close(): void };
  export function mkdtempSync(prefix: string): string;
}
declare module "node:crypto" {
  export function createHash(alg: string): { update(s: string): { digest(enc: "hex"): string } };
  export function createHmac(
    alg: string,
    key: string,
  ): { update(s: string): { digest(enc: "hex"): string } };
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
  export function randomUUID(): string;
}
declare module "node:path" {
  export function join(...p: string[]): string;
  export function dirname(p: string): string;
  export function relative(from: string, to: string): string;
  export function resolve(...p: string[]): string;
  export function isAbsolute(p: string): boolean;
  export const sep: string;
}
declare module "node:url" {
  export function fileURLToPath(u: string | URL): string;
}
interface ImportMeta {
  url: string;
}
declare module "node:os" {
  export function homedir(): string;
  export function tmpdir(): string;
  export function platform(): string;
}
declare module "node:child_process" {
  export function spawnSync(
    cmd: string,
    args: string[],
    o?: { input?: string; encoding?: "utf8"; stdio?: unknown; cwd?: string },
  ): { status: number | null; stdout: string; error?: Error };
}
declare module "node:http" {
  export interface IncomingMessage {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
    on(ev: "data", l: (c: Uint8Array) => void): void;
    on(ev: "end", l: () => void): void;
  }
  export interface ServerResponse {
    writeHead(status: number, headers?: Record<string, string>): void;
    end(body?: string): void;
  }
  export function createServer(l: (req: IncomingMessage, res: ServerResponse) => void): {
    listen(port: number, host: string, cb?: () => void): void;
    close(): void;
  };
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
  cwd(): string;
  exitCode: number | undefined;
  stdin: { isTTY?: boolean };
  stdout: { write(s: string): void; isTTY?: boolean };
  stderr: { write(s: string): void };
  on(ev: "SIGINT", l: () => void): void;
};
declare function fetch(
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: unknown },
): Promise<{
  ok: boolean;
  status: number;
  headers: { get(k: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
  body?: unknown;
}>;
declare class TextDecoder {
  decode(b?: Uint8Array, o?: { stream?: boolean }): string;
}
declare class TextEncoder {
  encode(s: string): Uint8Array;
}
declare function setTimeout(f: () => void, ms: number): unknown;
declare function clearTimeout(h: unknown): void;
declare class AbortController {
  readonly signal: { readonly aborted: boolean };
  abort(): void;
}
declare function setInterval(f: () => void, ms: number): unknown;
declare function clearInterval(h: unknown): void;
declare const crypto: { getRandomValues<T extends Uint8Array>(a: T): T };
declare class URL {
  constructor(u: string, base?: string);
  pathname: string;
  searchParams: URLSearchParams;
}
declare class URLSearchParams {
  constructor(init?: Record<string, string> | string);
  get(k: string): string | null;
  set(k: string, v: string): void;
  forEach(cb: (value: string, key: string) => void): void;
  toString(): string;
}
