// YAML subset: block maps/lists, scalars, quoted strings, nested flow [..]/{..}, block scalars (| and >),
// # comments. shortcut: no anchors/aliases/tags/merge keys/multi-line flow collections (rejected with an error), use
// expanded block form instead; upgrade to a real YAML dependency if configs outgrow this.
type V = unknown;

const unsupported = (t: string) =>
  new Error(
    `yaml: anchors (&), aliases (*) and tags (!) are not supported ("${t}"); repeat the value or quote the string`,
  );

function plain(t: string): V {
  if (/^[&*!]/.test(t)) throw unsupported(t);
  if (t === "" || t === "~" || t === "null") return null;
  if (t === "true") return true;
  if (t === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t;
}

/** Recursive-descent flow parser: scalars, "json strings", 'single quoted', [..], {..}. */
function flow(src: string): V {
  let i = 0;
  const ws = () => {
    while (src[i] === " ") i++;
  };
  function value(stop: string): V {
    ws();
    const c = src[i];
    if (c === "[") {
      i++;
      const a: V[] = [];
      for (ws(); src[i] !== "]"; ws()) {
        if (i >= src.length) throw new Error(`yaml: unterminated flow list "${src}"`);
        a.push(value(",]"));
        ws();
        if (src[i] === ",") i++;
      }
      i++;
      return a;
    }
    if (c === "{") {
      i++;
      const o: Record<string, V> = {};
      for (ws(); src[i] !== "}"; ws()) {
        if (i >= src.length) throw new Error(`yaml: unterminated flow map "${src}"`);
        const k = String(value(":,}"));
        ws();
        if (src[i] === ":") {
          i++;
          o[k] = value(",}");
        } else o[k] = null;
        ws();
        if (src[i] === ",") i++;
      }
      i++;
      return o;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      const v = JSON.parse(src.slice(i, j + 1));
      i = j + 1;
      return v;
    }
    if (c === "'") {
      let j = i + 1;
      while (j < src.length && !(src[j] === "'" && src[j + 1] !== "'")) j += src[j] === "'" ? 2 : 1;
      const v = src.slice(i + 1, j).replace(/''/g, "'");
      i = j + 1;
      return v;
    }
    const start = i;
    while (i < src.length && !stop.includes(src[i] as string)) i++;
    return plain(src.slice(start, i).trim());
  }
  const v = value("");
  ws();
  if (i < src.length) throw new Error(`yaml: unexpected "${src.slice(i)}"`);
  return v;
}

function scalar(s: string): V {
  const t = s.trim();
  if (t.startsWith("[") || t.startsWith("{") || t.startsWith('"') || t.startsWith("'"))
    return flow(t);
  return plain(t);
}

/** Replace `key: |` / `key: >` bodies with one JSON string line so the line-based parser can stay simple. */
function blockScalars(src: string): string {
  const raw = src.split("\n");
  const out: string[] = [];
  for (let n = 0; n < raw.length; n++) {
    const line = raw[n] as string;
    const m = /^(\s*(?:-\s+)?(?:[^\s#:][^#]*?:\s+|-\s+))([|>])([+-]?)\s*$/.exec(line);
    if (!m) {
      out.push(line);
      continue;
    }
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
    const rows = body.map((l) => l.slice(ind));
    let text = rows.join("\n");
    if (m[2] === ">") {
      text = "";
      rows.forEach((r, k) => {
        text += k === 0 ? r : r === "" ? "\n" : `${rows[k - 1] === "" ? "" : " "}${r}`;
      });
    }
    if (m[3] !== "-") text += "\n";
    out.push(`${m[1]}${JSON.stringify(text)}`);
  }
  return out.join("\n");
}

function stripComment(l: string): string {
  let q = "";
  for (let i = 0; i < l.length; i++) {
    const c = l[i] as string;
    if (q) {
      if (c === q) q = "";
    } else if (c === '"' || c === "'") q = c;
    else if (c === "#" && (i === 0 || l[i - 1] === " ")) return l.slice(0, i);
  }
  return l;
}

export function parseYaml(src: string): V {
  const lines = blockScalars(src)
    .split("\n")
    .map(stripComment)
    .filter((l) => l.trim() !== "" && l.trim() !== "---")
    .map((l) => ({ ind: l.length - l.trimStart().length, text: l.trim() }));
  let pos = 0;

  function block(ind: number): V {
    const first = lines[pos];
    if (!first || first.ind < ind) return null;
    return first.text.startsWith("- ") || first.text === "-" ? list(first.ind) : map(first.ind);
  }
  function entry(text: string, ind: number): [string, V] {
    const m = /^("[^"]*"|[^:]+?):(?:\s+(.*))?$/.exec(text);
    if (!m) throw new Error(`yaml: cannot parse "${text}"`);
    const key = (m[1] as string).replace(/^"|"$/g, "");
    if (/^[&*!]/.test(key) || key === "<<") throw unsupported(m[1] as string);
    if (m[2] !== undefined && m[2] !== "") return [key, scalar(m[2])];
    const next = lines[pos];
    // a list may sit at the same indent as its key
    if (next && (next.ind > ind || (next.ind === ind && next.text.startsWith("- "))))
      return [key, block(next.ind)];
    return [key, null];
  }
  function map(ind: number): Record<string, V> {
    const o: Record<string, V> = {};
    while (pos < lines.length && (lines[pos] as { ind: number }).ind === ind) {
      const l = lines[pos++] as { text: string };
      if (l.text.startsWith("- ")) {
        pos--;
        break;
      }
      const [k, v] = entry(l.text, ind);
      o[k] = v;
    }
    return o;
  }
  function list(ind: number): V[] {
    const a: V[] = [];
    while (pos < lines.length) {
      const l = lines[pos] as { ind: number; text: string };
      if (l.ind !== ind || !(l.text.startsWith("- ") || l.text === "-")) break;
      const rest = l.text.slice(1).trim();
      if (rest === "") {
        pos++;
        a.push(block(ind + 1));
      } else if (/^("[^"]*"|[^:"[{]+?):(\s|$)/.test(rest)) {
        // inline map start: treat the remainder as a map line at deeper indent
        lines[pos] = { ind: ind + 2, text: rest };
        a.push(map(ind + 2));
      } else {
        pos++;
        a.push(scalar(rest));
      }
    }
    return a;
  }
  const r = lines.length ? block(0) : {};
  if (pos < lines.length) throw new Error(`yaml: unexpected content "${lines[pos]?.text}"`);
  return r;
}

const PLAIN = /^[A-Za-z_/][A-Za-z0-9_ ./@-]*$/;
const RESERVED = /^(true|false|null|~|yes|no|on|off)$/i;
const key = (k: string) =>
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
          ? `${ind}${key(k)}:\n${stringifyYaml(x, `${ind}  `)}`
          : `${ind}${key(k)}: ${stringifyYaml(x, "").trimStart()}`,
      )
      .join("");
  }
  return `${scalarOut(v)}\n`;
}
