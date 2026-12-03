// Minimal YAML subset (block maps, block lists, scalars, JSON-style flow values, # comments).
// shortcut: no anchors, multiline scalars or tags; use JSON (valid YAML) for those.
type V = unknown;

function scalar(s: string): V {
  const t = s.trim();
  if (t === "" || t === "~" || t === "null") return null;
  if (t === "true") return true;
  if (t === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t.startsWith('"') || t.startsWith("{")) return JSON.parse(t);
  // shortcut: flow lists hold scalars only, no nesting
  if (t.startsWith("[") && t.endsWith("]"))
    return t.slice(1, -1).trim() === "" ? [] : t.slice(1, -1).split(",").map(scalar);
  if (t.startsWith("'") && t.endsWith("'") && t.length > 1)
    return t.slice(1, -1).replace(/''/g, "'");
  return t;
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
  const lines = src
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
