/** Whether the file `name` with this source is a registry entry exporting `exportName`. */
export function isEntry(name: string, source: string, exportName: string): boolean;
/** `export const order = <n>;` of a source, or Infinity when it has none. */
export function orderOf(source: string): number;
/** Entry base names from {file name: source}: by order when `ordered`, then by file name. */
export function entries(
  sources: Record<string, string>,
  exportName: string,
  ordered: boolean,
): string[];
export function ident(file: string, exportName: string): string;
export function renderResources(files: string[]): string;
export function renderKinds(files: string[]): string;
export function renderCommands(files: string[]): string;
export function renderSchema(
  base: Record<string, unknown> & { properties: Record<string, unknown> },
  kinds: [string, unknown][],
): string;
