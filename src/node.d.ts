// Minimal Node typings: avoids a @types/node dependency for the few APIs the CLI uses.
declare module "node:fs" {
  export function readFileSync(p: string | URL, enc: "utf8"): string;
  export function readFileSync(p: string | URL): Buffer;
  export function writeFileSync(p: string, data: string | Uint8Array, o?: { mode?: number }): void;
  export function appendFileSync(p: string, data: string, o?: { mode?: number }): void;
  export function mkdirSync(p: string, o?: { recursive: boolean; mode?: number }): void;
  export function readdirSync(p: string): string[];
  export function existsSync(p: string | URL): boolean;
  export function chmodSync(p: string, mode: number): void;
  export function rmSync(p: string, o?: { force?: boolean; recursive?: boolean }): void;
  export function statSync(p: string): {
    isDirectory(): boolean;
    isFile(): boolean;
    mtimeMs: number;
    mode: number;
  };
  export function realpathSync(p: string): string;
  export function renameSync(from: string, to: string): void;
  export function watch(p: string, l: () => void): { close(): void };
  export function mkdtempSync(prefix: string): string;
  export interface WriteStream {
    write(chunk: string | Uint8Array): boolean;
    end(): void;
  }
  export function createWriteStream(p: string): WriteStream;
}
declare module "node:events" {
  export function once(emitter: unknown, event: string): Promise<unknown[]>;
}
declare module "node:zlib" {
  export function createGzip(): {
    write(chunk: string | Uint8Array): boolean;
    end(): void;
    pipe(dest: unknown): unknown;
  };
  export function gunzipSync(b: Uint8Array): Buffer;
}
declare module "node:crypto" {
  export function createHash(alg: string): {
    update(s: string | Uint8Array): { digest(enc: "hex"): string };
  };
  export interface KeyObject {
    readonly type: string;
    export(o: { type: "pkcs8"; format: "pem" }): string;
    export(o: { format: "jwk" }): { kty?: string; crv?: string; x?: string };
  }
  export function generateKeyPairSync(type: "ed25519"): {
    publicKey: KeyObject;
    privateKey: KeyObject;
  };
  export function createPrivateKey(pem: string): KeyObject;
  export function sign(alg: null, data: Uint8Array, key: KeyObject): Buffer;
  export function verify(alg: null, data: Uint8Array, key: KeyObject, sig: Uint8Array): boolean;
  export function createHmac(
    alg: string,
    key: string,
  ): { update(s: string): { digest(enc: "hex"): string } };
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
  export function randomUUID(): string;
}
declare module "node:fs/promises" {
  export function mkdir(p: string, o?: { recursive: boolean }): Promise<void>;
  export function writeFile(p: string, data: string | Uint8Array): Promise<void>;
  export function readFile(p: string, enc: "utf8"): Promise<string>;
  export function readFile(p: string): Promise<Buffer>;
}
declare class Buffer extends Uint8Array {
  static from(s: string, enc?: "hex" | "utf8" | "base64"): Buffer;
  static from(b: ArrayBuffer): Buffer;
  static byteLength(s: string): number;
  toString(enc?: "hex" | "utf8" | "base64"): string;
  equals(o: Uint8Array): boolean;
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
  pid: number;
  platform: string;
  exitCode: number | undefined;
  stdin: { isTTY?: boolean };
  stdout: { write(s: string): void; isTTY?: boolean };
  stderr: { write(s: string): void };
  on(ev: "SIGINT", l: () => void): void;
};
interface RequestInit {
  method?: string;
  redirect?: "error" | "follow" | "manual";
  headers?: Record<string, string> | Headers;
  body?: string | Uint8Array;
  signal?: unknown;
}
declare class Headers {
  constructor(init?: Record<string, string> | Headers);
  get(k: string): string | null;
}
declare class Request {
  constructor(url: string, init?: RequestInit);
}
declare class Response {
  static json(body: unknown, init?: { status?: number }): Response;
  constructor(body?: string | null, init?: { status?: number; headers?: Record<string, string> });
  readonly ok: boolean;
  readonly status: number;
  readonly headers: Headers;
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
  readonly body: {
    getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> };
  } | null;
}
declare function fetch(url: string | URL | Request, init?: RequestInit): Promise<Response>;
declare class TextDecoder {
  decode(b?: Uint8Array, o?: { stream?: boolean }): string;
}
declare class TextEncoder {
  encode(s: string): Uint8Array;
}
declare function setTimeout(f: (...a: never[]) => void, ms: number): unknown;
declare function clearTimeout(h: unknown): void;
declare class AbortController {
  readonly signal: { readonly aborted: boolean };
  abort(): void;
}
declare function setInterval(f: () => void, ms: number): unknown;
declare function clearInterval(h: unknown): void;
declare const crypto: {
  getRandomValues<T extends Uint8Array>(a: T): T;
  subtle: {
    importKey(
      fmt: "jwk",
      key: { kty: string; crv: string; x: string },
      alg: string,
      extractable: boolean,
      usages: string[],
    ): Promise<unknown>;
    verify(alg: string, key: unknown, sig: Uint8Array, data: Uint8Array): Promise<boolean>;
  };
};
declare class URL {
  constructor(u: string | URL, base?: string | URL);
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
