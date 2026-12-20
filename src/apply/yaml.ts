// Dependency-free YAML for config files: block maps/lists, scalars, quoted strings, single-line flow
// [..]/{..}, block scalars (| and >), # comments, anchors (&a), aliases (*a) and merge keys (<<: *a,
// <<: [*a, *b]). Aliases are resolved by deep copy. Tags (!x), multiple documents and multi-line flow
// collections are rejected with an error that carries line and column. Every key and list item has a
// position (YamlDoc.at). patchYaml edits a file in place and formatYaml normalizes one, both line-based
// so comments, quoting and anchors survive. shortcut: complex keys and indentation indicators (|2) are
// not parsed; upgrade to a real YAML dependency if configs outgrow this.
type V = unknown;

export interface Pos {
  line: number;
  col: number;
}
export type Path = (string | number)[];

/** A syntax error of a config file with the place it was found (1-based line and column). */
export class ParseError extends Error {
  readonly line: number;
  readonly col: number;
  readonly reason: string;
  constructor(reason: string, line: number, col: number, lang = "yaml") {
    super(`${lang}: ${reason} (line ${line}, col ${col})`);
    this.reason = reason;
    this.line = line;
    this.col = col;
  }
}

/** A parsed document: the value, and where each key or list item was written. */
export interface YamlDoc {
  value: V;
  /** Position of the key or item at `path`; the nearest parent that has one when the value was aliased or merged. */
  at(path: Path): Pos | undefined;
}

/** Deep copy of a parsed value (plain JSON data). */
const clone = (v: V): V => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

const put = (o: Record<string, V>, k: string, v: V) => {
  if (k === "__proto__")
    Object.defineProperty(o, k, { value: v, enumerable: true, writable: true });
  else o[k] = v;
};

function plain(t: string, at: Pos): V {
  if (t.startsWith("!"))
    throw new ParseError(
      `tags (!) are not supported ("${t}"); remove the tag or quote the string`,
      at.line,
      at.col,
    );
  if (/^[&*]/.test(t))
    throw new ParseError(
      `unexpected "${t}": an anchor or alias stands before a whole value; quote the string if it is text`,
      at.line,
      at.col,
    );
  if (t === "" || t === "~" || t === "null") return null;
  if (t === "true") return true;
  if (t === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t;
}

/** Index of the `#` that starts a comment (outside quotes, at line start or after a space), or -1. */
export function commentIndex(l: string): number {
  let q = "";
  for (let i = 0; i < l.length; i++) {
    const c = l[i] as string;
    if (q) {
      if (c === q) q = "";
    } else if (c === '"' || c === "'") q = c;
    else if (c === "#" && (i === 0 || l[i - 1] === " ")) return i;
  }
  return -1;
}
const stripComment = (l: string): string => {
  const i = commentIndex(l);
  return i < 0 ? l : l.slice(0, i);
};

/** `key: |` / `key: >` / `- |` header (with optional comment): prefix, style and chomping indicator. */
const BLOCK_HEAD = /^(\s*(?:-\s+)?(?:[^\s#:][^#]*?:\s+|-\s+))([|>])([+-]?)\s*(?:#.*)?$/;
const ANCHOR = /^&([^\s,[\]{}]+)\s*/;
const ALIAS = /^\*([^\s,[\]{}]+)/;

interface Ln {
  ind: number;
  text: string;
  line: number;
  col: number;
}

/** The text of a block scalar body: `rows` are the dedented lines. */
function scalarText(style: string, chomp: string, rows: string[]): string {
  let text = rows.join("\n");
  if (style === ">") {
    text = "";
    rows.forEach((r, k) => {
      text += k === 0 ? r : r === "" ? "\n" : `${rows[k - 1] === "" ? "" : " "}${r}`;
    });
  }
  return chomp === "-" ? text : `${text}\n`;
}

/** Logical lines: comments and blanks gone, block scalar bodies folded into one JSON string line. */
function scan(src: string): Ln[] {
  const raw = src.replace(/^\uFEFF/, "").split(/\r?\n/);
  const out: Ln[] = [];
  let ended = false;
  for (let n = 0; n < raw.length; n++) {
    let line = raw[n] as string;
    const t = line.trim();
    if (t === "---" || t === "...") {
      if (t === "---" && out.length === 0 && !ended) continue;
      if (t === "..." && !ended) {
        ended = true;
        continue;
      }
      throw new ParseError(
        "multiple documents are not supported: one file is one document",
        n + 1,
        line.indexOf(t) + 1,
      );
    }
    const at = n;
    const m = BLOCK_HEAD.exec(line);
    if (m) {
      const base = line.length - line.trimStart().length;
      const body: string[] = [];
      while (n + 1 < raw.length) {
        const nx = raw[n + 1] as string;
        if (nx.trim() !== "" && nx.length - nx.trimStart().length <= base) break;
        body.push(nx);
        n++;
      }
      while (body.length && (body[body.length - 1] as string).trim() === "") body.pop();
      const ind = Math.min(
        ...body.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length),
      );
      line = `${m[1]}${JSON.stringify(
        scalarText(
          m[2] as string,
          m[3] as string,
          body.map((l) => l.slice(ind)),
        ),
      )}`;
    }
    const s = stripComment(line).trimEnd();
    if (s.trim() === "") continue;
    if (ended) throw new ParseError("content after the end of the document (`...`)", at + 1, 1);
    const ind = s.length - s.trimStart().length;
    out.push({ ind, text: s.trim(), line: at + 1, col: ind + 1 });
  }
  return out;
}

const KEY = /^("(?:[^"\\]|\\.)*"|'[^']*'|(?:[^:]|:(?![\s]|$))+?):(?:\s+(.*))?$/;

function keyName(k: string, at: Pos): string {
  if (k.startsWith('"'))
    try {
      return JSON.parse(k) as string;
    } catch {
      throw new ParseError(`invalid escape in key ${k}`, at.line, at.col);
    }
  if (k.startsWith("'")) return k.slice(1, -1).replace(/''/g, "'");
  const t = k.trim();
  if (/^[&*!]/.test(t) && t !== "<<")
    throw new ParseError(
      `${t[0] === "!" ? "tags (!)" : "anchors (&) and aliases (*)"} on a map key are not supported ("${t}"); put the anchor on the value`,
      at.line,
      at.col,
    );
  return t;
}

/** Merge sources (first wins) under the explicit keys of a map. */
function withMerges(explicit: Record<string, V>, merges: V[], at: Pos): Record<string, V> {
  if (!merges.length) return explicit;
  const out: Record<string, V> = {};
  for (const m of merges)
    for (const s of Array.isArray(m) ? m : [m]) {
      if (!s || typeof s !== "object" || Array.isArray(s))
        throw new ParseError(
          "the merge key `<<` takes an alias to a map or a list of such aliases",
          at.line,
          at.col,
        );
      for (const [k, v] of Object.entries(s as Record<string, V>))
        if (!Object.hasOwn(out, k)) put(out, k, clone(v));
    }
  for (const [k, v] of Object.entries(explicit)) put(out, k, v);
  return out;
}

export function parseYamlDoc(src: string): YamlDoc {
  const lines = scan(src);
  const pos = new Map<string, Pos>();
  const anchors = new Map<string, V>();
  let at = 0;
  const mark = (p: Path, line: number, col: number) => {
    pos.set(JSON.stringify(p), { line, col });
  };
  const alias = (name: string, line: number, col: number): V => {
    if (!anchors.has(name))
      throw new ParseError(`unknown alias *${name} (an anchor must come first)`, line, col);
    return clone(anchors.get(name));
  };

  /** Single-line flow collections and quoted scalars. */
  function flow(s: string, line: number, col0: number): V {
    let i = 0;
    const fail = (m: string, a = i) => new ParseError(m, line, col0 + a);
    const ws = () => {
      while (s[i] === " ") i++;
    };
    const unterminated = (what: string) =>
      fail(
        `unterminated flow ${what}: multi-line flow collections are not supported, close it on the same line`,
      );
    function value(stop: string): V {
      ws();
      const c = s[i];
      if (c === "&") {
        const m = ANCHOR.exec(s.slice(i));
        if (!m) throw fail("an anchor needs a name");
        i += m[0].length;
        const v = value(stop);
        anchors.set(m[1] as string, v);
        return v;
      }
      if (c === "*") {
        const m = ALIAS.exec(s.slice(i));
        if (!m) throw fail("an alias needs a name");
        const a = i;
        i += m[0].length;
        return alias(m[1] as string, line, col0 + a);
      }
      if (c === "[") {
        i++;
        const a: V[] = [];
        for (ws(); s[i] !== "]"; ws()) {
          if (i >= s.length) throw unterminated("list");
          a.push(value(",]"));
          ws();
          if (s[i] === ",") i++;
        }
        i++;
        return a;
      }
      if (c === "{") {
        const open = i;
        i++;
        const o: Record<string, V> = {};
        const merges: V[] = [];
        for (ws(); s[i] !== "}"; ws()) {
          if (i >= s.length) throw unterminated("map");
          const k = String(value(":,}"));
          ws();
          if (s[i] === ":") {
            i++;
            const v = value(",}");
            if (k === "<<") merges.push(v);
            else put(o, k, v);
          } else put(o, k, null);
          ws();
          if (s[i] === ",") i++;
        }
        i++;
        return withMerges(o, merges, { line, col: col0 + open });
      }
      if (c === '"') {
        let j = i + 1;
        while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
        if (j >= s.length) throw fail("unterminated string: multi-line strings are not supported");
        let v: V;
        try {
          v = JSON.parse(s.slice(i, j + 1));
        } catch {
          throw fail("invalid escape in string");
        }
        i = j + 1;
        return v;
      }
      if (c === "'") {
        let j = i + 1;
        while (j < s.length && !(s[j] === "'" && s[j + 1] !== "'")) j += s[j] === "'" ? 2 : 1;
        if (j >= s.length) throw fail("unterminated string: multi-line strings are not supported");
        const v = s.slice(i + 1, j).replace(/''/g, "'");
        i = j + 1;
        return v;
      }
      const start = i;
      while (i < s.length && !stop.includes(s[i] as string)) i++;
      return plain(s.slice(start, i).trim(), { line, col: col0 + start });
    }
    const v = value("");
    ws();
    if (i < s.length) throw fail(`unexpected "${s.slice(i)}"`);
    return v;
  }

  /** The value written on one line: an anchored value, an alias, a flow collection or a scalar. */
  function inline(s: string, line: number, col: number): V {
    const a = ANCHOR.exec(s);
    if (a) {
      const rest = s.slice(a[0].length);
      const v = rest === "" ? null : inline(rest, line, col + a[0].length);
      anchors.set(a[1] as string, v);
      return v;
    }
    if (s.startsWith("*")) {
      const m = ALIAS.exec(s);
      if (!m || m[0].length !== s.length)
        throw new ParseError(`unexpected "${s}" after an alias`, line, col);
      return alias(m[1] as string, line, col);
    }
    if (s.startsWith("[") || s.startsWith("{") || s.startsWith('"') || s.startsWith("'"))
      return flow(s, line, col);
    return plain(s, { line, col });
  }

  const isDash = (l: Ln) => l.text.startsWith("- ") || l.text === "-";

  function block(ind: number, path: Path): V {
    const first = lines[at];
    if (!first || first.ind < ind) return null;
    return isDash(first) ? list(first.ind, path) : map(first.ind, path);
  }

  /** Value of `key:` whose text after the colon is `rest`: inline, or the block on the following lines. */
  function after(rest: string, l: Ln, ind: number, path: Path): V {
    const a = ANCHOR.exec(rest);
    if (rest === "" || (a && a[0].length === rest.length)) {
      const next = lines[at];
      // a list may sit at the same indent as its key
      const v =
        next && (next.ind > ind || (next.ind === ind && isDash(next)))
          ? block(next.ind, path)
          : null;
      if (a) anchors.set(a[1] as string, v);
      return v;
    }
    return inline(rest, l.line, l.col + l.text.length - rest.length);
  }

  function map(ind: number, path: Path): Record<string, V> {
    const o: Record<string, V> = {};
    const merges: V[] = [];
    let mergeAt: Pos | undefined;
    while (at < lines.length && (lines[at] as Ln).ind === ind) {
      const l = lines[at++] as Ln;
      if (isDash(l)) {
        at--;
        break;
      }
      const m = KEY.exec(l.text);
      if (!m)
        throw new ParseError(`cannot parse "${l.text}" (expected "key: value")`, l.line, l.col);
      const here = { line: l.line, col: l.col };
      const key = keyName(m[1] as string, here);
      const v = after(m[2] ?? "", l, ind, [...path, key]);
      if (key === "<<") {
        merges.push(v);
        mergeAt = here;
        continue;
      }
      mark([...path, key], l.line, l.col);
      put(o, key, v);
    }
    if (!merges.length) return o;
    const out = withMerges(o, merges, mergeAt as Pos);
    for (const k of Object.keys(out))
      if (!pos.has(JSON.stringify([...path, k])))
        mark([...path, k], (mergeAt as Pos).line, (mergeAt as Pos).col);
    return out;
  }

  function list(ind: number, path: Path): V[] {
    const a: V[] = [];
    while (at < lines.length) {
      const l = lines[at] as Ln;
      if (l.ind !== ind || !isDash(l)) break;
      const rest = l.text.slice(1).trimStart();
      const gap = l.text.length - rest.length;
      const here = [...path, a.length];
      mark(here, l.line, l.col);
      const an = ANCHOR.exec(rest);
      if (rest === "" || (an && an[0].length === rest.length)) {
        at++;
        const v = block(ind + 1, here);
        if (an) anchors.set(an[1] as string, v);
        a.push(v);
      } else if (/^("[^"]*"|'[^']*'|[^:"'[{]+?):(\s|$)/.test(rest)) {
        if (/^[&*!]/.test(rest))
          throw new ParseError(
            "anchors, aliases and tags on a map key are not supported; put the anchor on its own line above the keys",
            l.line,
            l.col + gap,
          );
        // inline map start: the remainder is a map line at the column of its first key
        lines[at] = { ind: ind + gap, text: rest, line: l.line, col: l.col + gap };
        a.push(map(ind + gap, here));
      } else {
        at++;
        a.push(inline(rest, l.line, l.col + gap));
      }
    }
    return a;
  }

  const value = lines.length ? block(0, []) : {};
  if (at < lines.length) {
    const l = lines[at] as Ln;
    throw new ParseError(`unexpected content "${l.text}"`, l.line, l.col);
  }
  return {
    value,
    at(path) {
      for (let n = path.length; n >= 0; n--) {
        const p = pos.get(JSON.stringify(path.slice(0, n)));
        if (p) return p;
      }
      return undefined;
    },
  };
}

export function parseYaml(src: string): V {
  return parseYamlDoc(src).value;
}

/** Strict JSON with positions, for config files written as JSON. */
export function parseJsonDoc(src: string): YamlDoc {
  const starts = [0];
  for (let k = 0; k < src.length; k++) if (src[k] === "\n") starts.push(k + 1);
  const where = (i: number): Pos => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] as number) <= i) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: i - (starts[lo] as number) + 1 };
  };
  const pos = new Map<string, Pos>();
  let i = 0;
  const fail = (m: string, a = i): ParseError => {
    const p = where(a);
    return new ParseError(m, p.line, p.col, "json");
  };
  const ws = () => {
    while (i < src.length && /\s/.test(src[i] as string)) i++;
  };
  function str(): string {
    const start = i;
    i++;
    while (i < src.length && src[i] !== '"') i += src[i] === "\\" ? 2 : 1;
    if (i >= src.length) throw fail("unterminated string", start);
    i++;
    try {
      return JSON.parse(src.slice(start, i)) as string;
    } catch {
      throw fail("invalid string", start);
    }
  }
  function val(path: Path): V {
    ws();
    const c = src[i];
    if (c === "{") {
      i++;
      const o: Record<string, V> = {};
      ws();
      if (src[i] === "}") {
        i++;
        return o;
      }
      for (;;) {
        ws();
        if (src[i] !== '"') throw fail("expected a string key");
        const at = i;
        const k = str();
        ws();
        if (src[i] !== ":") throw fail('expected ":"');
        i++;
        const p = where(at);
        pos.set(JSON.stringify([...path, k]), p);
        put(o, k, val([...path, k]));
        ws();
        if (src[i] === ",") i++;
        else if (src[i] === "}") {
          i++;
          return o;
        } else throw fail('expected "," or "}"');
      }
    }
    if (c === "[") {
      i++;
      const a: V[] = [];
      ws();
      if (src[i] === "]") {
        i++;
        return a;
      }
      for (;;) {
        ws();
        pos.set(JSON.stringify([...path, a.length]), where(i));
        a.push(val([...path, a.length]));
        ws();
        if (src[i] === ",") i++;
        else if (src[i] === "]") {
          i++;
          return a;
        } else throw fail('expected "," or "]"');
      }
    }
    if (c === '"') return str();
    const m = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
    m.lastIndex = i;
    const t = m.exec(src);
    if (!t) throw fail(`unexpected ${i >= src.length ? "end of file" : `"${src[i]}"`}`);
    i += t[0].length;
    try {
      return JSON.parse(t[0]);
    } catch {
      throw fail("invalid number", i - t[0].length);
    }
  }
  const value = val([]);
  ws();
  if (i < src.length) throw fail(`unexpected "${src[i]}" after the document`);
  return {
    value,
    at(path) {
      for (let n = path.length; n >= 0; n--) {
        const p = pos.get(JSON.stringify(path.slice(0, n)));
        if (p) return p;
      }
      return undefined;
    },
  };
}

/** A config text (JSON when it starts with `{`, else YAML) with positions. */
export const parseDoc = (text: string): YamlDoc =>
  text.trimStart().startsWith("{") ? parseJsonDoc(text) : parseYamlDoc(text);

const PLAIN = /^[A-Za-z_/][A-Za-z0-9_ ./@-]*$/;
const RESERVED = /^(true|false|null|~|yes|no|on|off)$/i;
export const yamlKey = (k: string) =>
  PLAIN.test(k) && !RESERVED.test(k) && !k.includes(" ") ? k : JSON.stringify(k);
function scalarOut(v: unknown): string {
  if (typeof v === "string")
    return PLAIN.test(v) && !RESERVED.test(v) && v.trim() === v ? v : JSON.stringify(v);
  return JSON.stringify(v ?? null);
}

/** Block-style YAML that parseYaml reads back (used to print adopted live values). */
export function stringifyYaml(v: unknown, ind = ""): string {
  if (Array.isArray(v)) {
    if (!v.length) return "[]\n";
    return v
      .map((x) => {
        const body = stringifyYaml(x, `${ind}  `);
        return x && typeof x === "object" && Object.keys(x).length
          ? `${ind}- ${body.slice(ind.length + 2)}`
          : `${ind}- ${body.trimStart()}`;
      })
      .join("");
  }
  if (v && typeof v === "object") {
    const es = Object.entries(v as Record<string, unknown>);
    if (!es.length) return "{}\n";
    return es
      .map(([k, x]) =>
        x && typeof x === "object" && Object.keys(x).length
          ? `${ind}${yamlKey(k)}:\n${stringifyYaml(x, `${ind}  `)}`
          : `${ind}${yamlKey(k)}: ${stringifyYaml(x, "").trimStart()}`,
      )
      .join("");
  }
  return `${scalarOut(v)}\n`;
}

// --- line-based editing (patchYaml, formatYaml) ---

type RowKind = "blank" | "comment" | "body" | "code";
interface Row {
  k: RowKind;
  ind: number;
}

/** Which lines hold structure: blank, comment-only, block scalar body, or code. Lines carry no `\r`. */
function classify(lines: string[]): Row[] {
  const rows: Row[] = [];
  for (let n = 0; n < lines.length; n++) {
    const l = lines[n] as string;
    const ind = l.length - l.trimStart().length;
    const t = l.trim();
    if (t === "") rows.push({ k: "blank", ind });
    else if (t.startsWith("#")) rows.push({ k: "comment", ind });
    else {
      rows.push({ k: "code", ind });
      if (BLOCK_HEAD.test(l)) {
        const start = rows.length;
        while (n + 1 < lines.length) {
          const nx = lines[n + 1] as string;
          if (nx.trim() !== "" && nx.length - nx.trimStart().length <= ind) break;
          rows.push({ k: "body", ind: nx.length - nx.trimStart().length });
          n++;
        }
        // blank lines after the body belong to the gap before the next key, not to the scalar
        for (let b = rows.length - 1; b >= start && (lines[b] as string).trim() === ""; b--)
          rows[b] = { k: "blank", ind: 0 };
      }
    }
  }
  return rows;
}

export interface PatchResult {
  text: string;
  /** Fields left as they were, by name. */
  skipped: string[];
  /** Why each skipped field was left. */
  reasons: Record<string, string>;
  /** Whether an item matched. */
  matched: boolean;
}

/** `key:` at the start of a line (the key quoted or plain), followed by a space or the end. */
const KEY_AT = /^((?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s:#](?:[^:#]|:(?!\s|$))*?)\s*:)(?=\s|$)/;
const keyText = (k: string) => {
  const t = k.replace(/\s*:$/, "");
  return t.startsWith('"') ? (JSON.parse(t) as string) : t.startsWith("'") ? t.slice(1, -1) : t;
};
const isInline = (v: unknown) =>
  v === null ||
  typeof v !== "object" ||
  (Array.isArray(v) ? v.length === 0 : Object.keys(v as object).length === 0);

interface Spot {
  lines: string[];
  rows: Row[];
  /** First line of the item and one past its last. */
  start: number;
  end: number;
  /** Column of the item's keys. */
  col: number;
  /** The item as parsed (aliases and merges resolved). */
  item: Record<string, unknown>;
  /** Why the item cannot be edited in place. */
  blocked?: string;
}

const blockedSpot = (
  lines: string[],
  rows: Row[],
  item: Record<string, unknown>,
  why: string,
): Spot => ({
  lines,
  rows,
  start: 0,
  end: 0,
  col: 0,
  item,
  blocked: why,
});

/** Finds the item of `kind` (a list item, or the map of a singleton kind) that `match` accepts. */
function locate(
  text: string,
  kind: string,
  under: string[],
  match: (item: Record<string, unknown>) => boolean,
): Spot | null {
  const doc = parseYamlDoc(text);
  let node: unknown = doc.value;
  for (const p of under) node = (node as Record<string, unknown> | null)?.[p];
  const sec = (node as Record<string, unknown> | null)?.[kind];
  if (sec === null || sec === undefined || typeof sec !== "object") return null;
  const secPath = [...under, kind];
  const keyPos = doc.at(secPath);
  if (!keyPos) return null;
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const rows = classify(lines);
  const keyLine = keyPos.line - 1;
  const keyInd = keyPos.col - 1;
  let secEnd = lines.length;
  for (let n = keyLine + 1; n < lines.length; n++) {
    const r = rows[n] as Row;
    if (r.k !== "code") continue;
    const dash = (lines[n] as string).trimStart().startsWith("-");
    if (r.ind < keyInd || (r.ind === keyInd && !dash)) {
      secEnd = n;
      break;
    }
  }
  // a value after `kind:` on the same line means flow style (or an alias)
  const flowStyle =
    stripComment((lines[keyLine] as string).slice(keyInd).replace(KEY_AT, "")).trim() !== "";
  const trimEnd = (from: number, to: number) => {
    let e = to;
    while (e > from && ["blank", "comment"].includes((rows[e - 1] as Row).k)) e--;
    return e;
  };
  const firstCode = (from: number, to: number) => {
    for (let n = from; n < to; n++) if ((rows[n] as Row).k === "code") return n;
    return -1;
  };
  if (Array.isArray(sec)) {
    for (let i = 0; i < sec.length; i++) {
      const item = sec[i] as Record<string, unknown>;
      if (!item || typeof item !== "object" || !match(item)) continue;
      const p = doc.at([...secPath, i]);
      if (!p || flowStyle) return blockedSpot(lines, rows, item, "flow style");
      const start = p.line - 1;
      const next = i + 1 < sec.length ? doc.at([...secPath, i + 1]) : undefined;
      const end = trimEnd(start, next ? next.line - 1 : secEnd);
      const dm = /^(\s*)-(\s*)(.*)$/.exec(lines[start] as string) as RegExpExecArray;
      const rest = stripComment(dm[3] as string).trim();
      if (/^[[{]/.test(rest)) return blockedSpot(lines, rows, item, "flow style");
      if (rest.startsWith("*")) return blockedSpot(lines, rows, item, "an alias");
      let col = (dm[1] as string).length + 1 + (dm[2] as string).length;
      if (rest === "") {
        const f = firstCode(start + 1, end);
        col = f < 0 ? col : (rows[f] as Row).ind;
      }
      return { lines, rows, start, end, col, item };
    }
    return null;
  }
  const item = sec as Record<string, unknown>;
  if (!match(item)) return null;
  if (flowStyle) return blockedSpot(lines, rows, item, "flow style");
  const start = firstCode(keyLine + 1, secEnd);
  if (start < 0) return null;
  return { lines, rows, start, end: trimEnd(start, secEnd), col: (rows[start] as Row).ind, item };
}

const ANCHORED = /(^|[\s:[{,-])&[^\s,[\]{}]+/;

/**
 * Sets `fields` on the item of top-level `kind` that `match` accepts, changing only the lines of those
 * fields: comments, blank lines, key order and quoting elsewhere stay byte-identical, and a trailing
 * `# comment` on a one-line field stays. A field that is a variable or secret reference (`${...}`), in
 * a flow-style or aliased item, anchored, or listed in `writeOnly` is left alone and named in
 * `skipped`. `under` names the map that holds the kind (["environments", "prod"] for an overlay).
 */
export function patchYaml(
  text: string,
  kind: string,
  match: (item: Record<string, unknown>) => boolean,
  fields: Record<string, unknown>,
  o: { under?: string[]; writeOnly?: string[] } = {},
): PatchResult {
  const under = o.under ?? [];
  const skipped: string[] = [];
  const reasons: Record<string, string> = {};
  const skip = (f: string, why: string) => {
    skipped.push(f);
    reasons[f] = why;
  };
  const cr = text.includes("\r\n") ? "\r" : "";
  let cur = text;
  let matched = false;
  for (const [field, value] of Object.entries(fields)) {
    if (o.writeOnly?.includes(field)) {
      skip(field, "write-only (secret)");
      continue;
    }
    const s = locate(cur, kind, under, match);
    if (!s) {
      if (matched) skip(field, "item not found");
      continue;
    }
    matched = true;
    if (s.blocked) {
      skip(field, s.blocked);
      continue;
    }
    if (JSON.stringify(s.item[field] ?? null).includes("${")) {
      skip(field, "variable or secret reference");
      continue;
    }
    if (Object.hasOwn(s.item, field) && JSON.stringify(s.item[field]) === JSON.stringify(value))
      continue;
    // the lines of the field: its key line and what is indented below it
    let from = -1;
    let to = -1;
    for (let n = s.start; n < s.end && from < 0; n++) {
      const row = s.rows[n] as Row;
      if (row.k !== "code" || (n !== s.start && row.ind !== s.col)) continue;
      const line = s.lines[n] as string;
      const km = KEY_AT.exec(line.slice(n === s.start ? s.col : row.ind));
      if (!km || keyText(km[1] as string) !== field) continue;
      from = n;
      to = n + 1;
      while (to < s.end) {
        const r = s.rows[to] as Row;
        const dash = (s.lines[to] as string).trimStart().startsWith("-");
        if (r.k === "code" && (r.ind < s.col || (r.ind === s.col && !dash))) break;
        to++;
      }
      while (to > from + 1 && ["blank", "comment"].includes((s.rows[to - 1] as Row).k)) to--;
    }
    const lines = s.lines.map((l) => `${l}${cr}`);
    const ind = " ".repeat(s.col);
    if (from >= 0) {
      if (s.lines.slice(from, to).some((l) => ANCHORED.test(stripComment(l)))) {
        skip(field, "anchored value (other keys alias it)");
        continue;
      }
      const old = s.lines[from] as string;
      const keyCol = from === s.start ? s.col : (s.rows[from] as Row).ind;
      const head = old.slice(
        0,
        keyCol + ((KEY_AT.exec(old.slice(keyCol)) as RegExpExecArray)[1] as string).length,
      );
      const ci = commentIndex(old);
      const comment =
        ci < 0 ? "" : old.slice(ci - (old.slice(0, ci).length - old.slice(0, ci).trimEnd().length));
      const body = isInline(value)
        ? [`${head} ${stringifyYaml(value).trim()}${comment}`]
        : [`${head}${comment}`, ...stringifyYaml(value, `${ind}  `).trimEnd().split("\n")];
      lines.splice(from, to - from, ...body.map((l) => `${l}${cr}`));
    } else {
      const body = isInline(value)
        ? [`${ind}${yamlKey(field)}: ${stringifyYaml(value).trim()}`]
        : [`${ind}${yamlKey(field)}:`, ...stringifyYaml(value, `${ind}  `).trimEnd().split("\n")];
      lines.splice(s.end, 0, ...body.map((l) => `${l}${cr}`));
    }
    cur = lines.join("\n");
    // the last element is the (maybe empty) text after the final newline: it carries no `\r`
    if (cr && cur.endsWith("\r")) cur = cur.slice(0, -1);
  }
  return { text: cur, skipped, reasons, matched };
}

/** The JSON twin of patchYaml: JSON has no comments, so the file is re-written with 2-space indent. */
export function patchJson(
  text: string,
  kind: string,
  match: (item: Record<string, unknown>) => boolean,
  fields: Record<string, unknown>,
  o: { under?: string[]; writeOnly?: string[] } = {},
): PatchResult {
  const doc = JSON.parse(text) as Record<string, unknown>;
  let node: unknown = doc;
  for (const p of o.under ?? []) node = (node as Record<string, unknown> | null)?.[p];
  const sec = (node as Record<string, unknown> | null)?.[kind];
  const items = Array.isArray(sec) ? sec : sec && typeof sec === "object" ? [sec] : [];
  const item = items.find(
    (i) => i && typeof i === "object" && match(i as Record<string, unknown>),
  ) as Record<string, unknown> | undefined;
  const skipped: string[] = [];
  const reasons: Record<string, string> = {};
  if (!item) return { text, skipped, reasons, matched: false };
  for (const [f, v] of Object.entries(fields)) {
    const why = o.writeOnly?.includes(f)
      ? "write-only (secret)"
      : JSON.stringify(item[f] ?? null).includes("${")
        ? "variable or secret reference"
        : "";
    if (why) {
      skipped.push(f);
      reasons[f] = why;
    } else item[f] = v;
  }
  return { text: `${JSON.stringify(doc, null, 2)}\n`, skipped, reasons, matched: true };
}

/** The file-level keys, in the order `formatYaml` writes them before the kinds. */
export const FILE_KEYS = [
  "$schema",
  "version",
  "include",
  "defaults",
  "variables",
  "environments",
  "orgs",
];

/** Drops repeated and edge blank lines. */
const squeeze = (ls: string[]): string[] => {
  const out: string[] = [];
  for (const l of ls) if (l !== "" || (out.length && out[out.length - 1] !== "")) out.push(l);
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
};

/**
 * Normalizes a config file without changing what it says: top-level keys in canonical order (file keys,
 * then `kinds` in apply order, then any other key as written), a 2-space grid, one blank line between
 * top-level keys, no trailing spaces, one final newline. Comments stay with the key below them; anchors,
 * quoting and block scalars are kept. Idempotent. Throws a ParseError when the file does not parse.
 */
export function formatYaml(text: string, kinds: readonly string[]): string {
  parseYamlDoc(text);
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "---" && l.trim() !== "...");
  const rows = classify(lines);
  const starts: number[] = [];
  for (let n = 0; n < lines.length; n++) {
    const r = rows[n] as Row;
    if (r.k === "code" && r.ind === 0 && !(lines[n] as string).startsWith("-")) starts.push(n);
  }
  const first = starts[0] ?? lines.length;
  if (rows.slice(0, first).some((r) => r.k !== "blank" && r.k !== "comment"))
    return `${lines.join("\n").trimEnd()}\n`;
  // before the first key: the editor hint and a comment block set off by a blank line stay on top
  const pre = lines.slice(0, first);
  let h = 0;
  while (h < pre.length && (pre[h] === "" || /^#\s*yaml-language-server:/.test(pre[h] as string)))
    h++;
  const rest = pre.slice(h);
  const lastBlank = rest.lastIndexOf("");
  const header = squeeze([...pre.slice(0, h), ...(lastBlank >= 0 ? rest.slice(0, lastBlank) : [])]);
  let lead = (lastBlank >= 0 ? rest.slice(lastBlank + 1) : rest).map((l) => l.trim());
  interface Sec {
    key: string;
    lead: string[];
    body: string[];
  }
  const secs: Sec[] = [];
  starts.forEach((s, idx) => {
    const stop = starts[idx + 1] ?? lines.length;
    // comments directly above the next key (no blank line between) belong to it
    let end = stop;
    if (idx + 1 < starts.length)
      while (end > s + 1 && (rows[end - 1] as Row).k === "comment") end--;
    const km = KEY_AT.exec(lines[s] as string);
    secs.push({
      key: km ? keyText(km[1] as string) : "",
      lead,
      body: reindent(lines.slice(s, end), rows.slice(s, end)),
    });
    lead = lines.slice(end, stop).map((l) => l.trim());
  });
  const rank = (k: string) => {
    const a = FILE_KEYS.indexOf(k);
    if (a >= 0) return a;
    const b = kinds.indexOf(k);
    return b >= 0 ? FILE_KEYS.length + b : Number.POSITIVE_INFINITY;
  };
  const blocks = secs
    .map((s, i) => ({ s, i, r: rank(s.key) }))
    .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r < b.r ? -1 : 1))
    .map(({ s }) => [...s.lead, ...s.body].join("\n"));
  const out = [header.join("\n"), ...blocks].filter((b) => b !== "");
  return out.length ? `${out.join("\n\n")}\n` : "";
}

/** Lines of one top-level section on a 2-space grid; block scalar bodies keep their shape. */
function reindent(lines: string[], rows: Row[]): string[] {
  const out: string[] = [];
  const stack: { old: number; now: number }[] = [{ old: 0, now: 0 }];
  let body: { base: number; now: number } | undefined;
  let blank = false;
  const gridOf = (old: number) => {
    let k = stack.length - 1;
    while (k > 0 && (stack[k] as { old: number }).old > old) k--;
    const top = stack[k] as { old: number; now: number };
    return top.old === old ? top.now : top.now + 2;
  };
  for (let n = 0; n < lines.length; n++) {
    const r = rows[n] as Row;
    const l = lines[n] as string;
    if (r.k === "body") {
      out.push(
        l.trim() === "" || !body
          ? ""
          : `${" ".repeat(body.now + r.ind - body.base)}${l.trimStart()}`,
      );
      blank = false;
      continue;
    }
    body = undefined;
    if (r.k === "blank") {
      if (!blank && out.length) out.push("");
      blank = true;
      continue;
    }
    blank = false;
    if (r.k === "comment") {
      // on the grid of the line it describes (the section's own indent when none follows)
      let c = n + 1;
      while (c < lines.length && (rows[c] as Row).k !== "code") c++;
      out.push(`${" ".repeat(c < lines.length ? gridOf((rows[c] as Row).ind) : 0)}${l.trim()}`);
      continue;
    }
    while (stack.length > 1 && (stack[stack.length - 1] as { old: number }).old > r.ind)
      stack.pop();
    const top = stack[stack.length - 1] as { old: number; now: number };
    let now = top.now;
    if (top.old !== r.ind) {
      now = top.now + 2;
      stack.push({ old: r.ind, now });
    }
    const t = l.trim();
    let text = t;
    let keyCol = now;
    if (t.startsWith("- ") || t === "-") {
      const rest = t.slice(1).trimStart();
      text = rest === "" ? "-" : `- ${rest}`;
      if (/^("[^"]*"|'[^']*'|[^:"'[{]+?):(\s|$)/.test(rest)) {
        stack.push({ old: r.ind + (t.length - rest.length), now: now + 2 });
        keyCol = now + 2;
      }
    }
    if (BLOCK_HEAD.test(l)) {
      let base = Number.POSITIVE_INFINITY;
      for (let m = n + 1; m < lines.length && (rows[m] as Row).k === "body"; m++)
        if ((lines[m] as string).trim() !== "") base = Math.min(base, (rows[m] as Row).ind);
      body = { base, now: keyCol + 2 };
    }
    out.push(`${" ".repeat(now)}${text}`);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
}
