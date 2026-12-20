// Additions to node.d.ts for `doctor --url|--project` and the dev edge's read routes. Kept in a
// file of their own so the base typings stay untouched; interfaces merge with the classes there.
interface URL {
  origin: string;
  protocol: string;
  host: string;
  hostname: string;
  port: string;
  href: string;
  search: string;
}
interface URLSearchParams {
  readonly size: number;
  getAll(k: string): string[];
  has(k: string): boolean;
  [Symbol.iterator](): IterableIterator<[string, string]>;
}
declare const AbortSignal: { timeout(ms: number): unknown };
declare function btoa(s: string): string;
declare function atob(s: string): string;
declare module "node:fs" {
  export function realpathSync(p: string): string;
}
declare module "node:http" {
  export interface IncomingMessage {
    on(ev: "close", l: () => void): void;
  }
  export interface ServerResponse {
    write(chunk: string): boolean;
    end(body?: string | Uint8Array): void;
  }
}
