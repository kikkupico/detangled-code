// Clojure and ClojureScript. The syntax is a handful of brackets, so it is read here rather
// than by a grammar: what matters is which forms define names, and that is a convention
// (`def…`) rather than syntax, macros included.
import type { DeclKind, FileInfo, Ref, RefKind } from '../symbols.js';
import type { Language } from './index.js';
import { byModuleName } from './modulename.js';

interface Form {
  t: 'list' | 'vec' | 'map' | 'set' | 'fn' | 'sym' | 'kw' | 'atom' | 'quote' | 'cond';
  text: string;
  kids: Form[];
  start: number;
  end: number;
}

const DELIMITER = /[\s,()[\]{}";]/;

function parse(text: string): Form[] {
  let i = 0;
  let line = 1;
  const step = () => { if (text[i] === '\n') line++; i++; };
  const skip = () => {
    while (i < text.length) {
      if (/[\s,]/.test(text[i])) step();
      else if (text[i] === ';' || (text.startsWith('#!', i))) { while (i < text.length && text[i] !== '\n') i++; }
      else if (text.startsWith('#_', i)) { i += 2; form(); }
      else break;
    }
  };
  const until = (close: string): Form[] => {
    const out: Form[] = [];
    for (;;) {
      skip();
      if (i >= text.length) return out;
      if (text[i] === close) { i++; return out; }
      if (')]}'.includes(text[i])) { i++; continue; } // unbalanced: read on
      const f = form();
      if (f) out.push(f);
    }
  };
  const form = (): Form | null => {
    skip();
    if (i >= text.length) return null;
    const start = line;
    const make = (t: Form['t'], kids: Form[] = [], s = ''): Form => ({ t, kids, text: s, start, end: line });
    const c = text[i];
    if (c === '(') { i++; return make('list', until(')')); }
    if (c === '[') { i++; return make('vec', until(']')); }
    if (c === '{') { i++; return make('map', until('}')); }
    if (')]}'.includes(c)) return null;
    if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') { if (text[i] === '\\') step(); step(); }
      i++;
      return make('atom');
    }
    if (c === '\\') { i += 2; while (i < text.length && !DELIMITER.test(text[i])) i++; return make('atom'); }
    if (c === "'") { i++; const f = form(); return make('quote', f ? [f] : []); }
    if (c === '`' || c === '@' || c === '~') { i++; if (text[i] === '@') i++; return form(); }
    if (c === '^') { i++; const meta = form(); const f = form(); return f && { ...f, start, kids: f.kids, ...(meta && f.t === 'sym' ? {} : {}) }; }
    if (c === '#') {
      const n = text[i + 1];
      if (n === '(') { i += 2; return make('fn', until(')')); }
      if (n === '{') { i += 2; return make('set', until('}')); }
      if (n === '"') { i++; return form(); }
      if (n === "'") { i += 2; return form(); }
      if (n === '?') { i += text[i + 2] === '@' ? 3 : 2; const f = form(); return make('cond', f?.kids.filter((_, k) => k % 2 === 1) ?? []); }
      if (n === '^') { i++; return form(); }
      i++;
      while (i < text.length && !DELIMITER.test(text[i])) i++; // a tag: #js, #inst, #:ns
      return form();
    }
    const from = i;
    while (i < text.length && !DELIMITER.test(text[i])) i++;
    const s = text.slice(from, i);
    return make(s[0] === ':' ? 'kw' : /^[-+]?\d/.test(s) ? 'atom' : 'sym', [], s);
  };
  const out: Form[] = [];
  while (i < text.length) {
    const f = form();
    if (f) out.push(f); else if (i < text.length) step();
  }
  return out;
}

const split = (s: string): [string | null, string] => { const k = s.indexOf('/'); return k > 0 && k < s.length - 1 ? [s.slice(0, k), s.slice(k + 1)] : [null, s]; };
const headOf = (f: Form): string => (f.t === 'list' && f.kids[0]?.t === 'sym' ? split(f.kids[0].text)[1] : '');
/** Forms whose first vector pairs names with values. */
const BINDS = /^(?:let|let\*|loop|for|doseq|dotimes|with-open|go-loop|(?:when|if)-(?:let|some)(?:\*|)|plet|let-kvs|mlet|with-let)$/;
const FNS = /^(?:fn\*?|def.*|reify|proxy|letfn|extend-type|extend-protocol|extend)$/;

function destructured(f: Form, into: Set<string>): void {
  if (f.t === 'sym') { if (f.text !== '&') into.add(split(f.text)[1]); return; }
  if (f.t === 'vec') {
    // `[x :- Type]`: what follows `:-` is a schema.
    f.kids.forEach((k, i) => { if (f.kids[i - 1]?.text !== ':-') destructured(k, into); });
  } else if (f.t === 'map') {
    for (let i = 0; i < f.kids.length; i += 2) {
      const k = f.kids[i];
      const v = f.kids[i + 1];
      if (k.t !== 'kw') destructured(k, into);
      else if (/(?:^:|\/)(?:keys|syms|strs)$/.test(k.text)) for (const x of v?.kids ?? []) into.add(split(x.text.replace(/^::?/, ''))[1]);
      else if (k.text === ':as' && v) destructured(v, into);
    }
  }
}

/** Every name bound anywhere in a top-level form, taken as local to all of it. */
function localNames(f: Form, into: Set<string>): void {
  const head = headOf(f);
  if (BINDS.test(head)) {
    const v = f.kids.find((k) => k.t === 'vec');
    v?.kids.forEach((k, i) => { if (i % 2 === 0 && k.t !== 'kw') destructured(k, into); if (k.t === 'kw' && k.text === ':let') localNames({ ...f, kids: [f.kids[0], v.kids[i + 1]] }, into); });
  } else if (FNS.test(head) && !/^def(?:$|once|multi|test)/.test(head)) {
    const v = f.kids.find((k, i) => i > 0 && k.t === 'vec');
    if (v) destructured(v, into);
    for (const k of f.kids.slice(1)) {
      // An arity `([x] …)`, or a method `(name [this x] …)`.
      if (k.t === 'list') { const p = k.kids.slice(0, 2).find((x) => x.t === 'vec'); if (p) destructured(p, into); }
    }
    if (/^fn/.test(head) && f.kids[1]?.t === 'sym') into.add(f.kids[1].text);
    if (head === 'letfn') for (const k of f.kids[1]?.kids ?? []) { if (k.kids[0]) into.add(k.kids[0].text); if (k.kids[1]) destructured(k.kids[1], into); }
  } else if (head === 'catch' && f.kids[2]?.t === 'sym') into.add(f.kids[2].text);
  else if (/^(?:as->|cond->\*)$/.test(head) && f.kids[2]?.t === 'sym') into.add(f.kids[2].text);
  for (const k of f.kids) localNames(k, into);
}

const KINDS: [RegExp, DeclKind][] = [
  [/^defmacro/, 'macro'], [/^(?:defrecord|deftype)$/, 'class'], [/^(?:defprotocol|definterface)/, 'interface'],
  [/^deftest/, 'block'], [/^defmethod/, 'instance'], [/^(?:defn|defmulti|defc)/, 'function'], [/^def/, 'variable'],
];

function analyze(_path: string, text: string, refs = true): FileInfo {
  const info: FileInfo = {
    decls: [], topNames: new Set(), imports: new Map(), reexports: new Map(), starExports: [], open: [], refsByLine: new Map(),
  };
  const partOf = new Map<string, string>();
  const push = (ln: number, r: Ref) => {
    const list = info.refsByLine.get(ln);
    if (list) list.push(r); else info.refsByLine.set(ln, [r]);
  };
  const lines = text.split('\n');
  const add = (name: string, kind: DeclKind, f: Form) => {
    let start = f.start;
    while (start > 1 && /^\s*;/.test(lines[start - 2])) start--;
    // One name may be defined per platform (`#?(:clj … :cljs …)`): each is its own range.
    info.decls.push({ name, top: name, kind, start, end: f.end });
    info.topNames.add(name);
  };

  const requires = (clause: Form) => {
    const all = clause.kids[0].text === ':use';
    const libs = clause.kids.slice(1).flatMap(function flat(k): Form[] { return k.t === 'cond' ? k.kids.flatMap((x) => (x.t === 'vec' && x.kids[0]?.t === 'vec' ? x.kids : [x])).flatMap(flat) : k.t === 'quote' ? k.kids.flatMap(flat) : [k]; });
    for (const lib of libs) {
      const spec = lib.t === 'sym' ? lib.text : lib.kids[0]?.text;
      if (!spec || lib.t === 'kw') continue;
      info.imports.set(spec, { spec, imported: '*' });
      if (all) info.open!.push({ spec, as: spec, qualified: false, hiding: [] });
      for (let i = 1; i < lib.kids.length; i += 2) {
        const [k, v] = [lib.kids[i], lib.kids[i + 1]];
        if (!v) continue;
        if (k.text === ':as' || k.text === ':as-alias') info.imports.set(v.text, { spec, imported: '*' });
        else if (/^:refer/.test(k.text) || k.text === ':only') {
          if (v.text === ':all') info.open!.push({ spec, as: spec, qualified: false, hiding: [] });
          for (const x of v.kids) {
            info.imports.set(x.text, { spec, imported: x.text });
            if (refs) push(x.start, { name: x.text, kind: 'imports' });
          }
        }
      }
    }
  };

  const tops: Form[] = [];
  const collect = (f: Form): void => {
    if (f.t === 'cond' || headOf(f) === 'do') { for (const k of f.t === 'cond' ? f.kids : f.kids.slice(1)) collect(k); return; }
    if (f.t !== 'list') return;
    const head = headOf(f);
    if (head === 'comment') return;
    if (head === 'ns' || head === 'require' || head === 'use') {
      if (head !== 'ns') requires({ ...f, kids: [{ ...f.kids[0], text: `:${head}` }, ...f.kids.slice(1)] });
      else for (const c of f.kids.flatMap((k) => (k.t === 'cond' ? k.kids : [k]))) if (c.t === 'list' && /^:(?:require|require-macros|use|use-macros)$/.test(c.kids[0]?.text ?? '')) requires(c);
      return;
    }
    tops.push(f);
    const id = f.kids[1];
    if (/^extend/.test(head) && id?.t === 'sym') { add(`${id.text} (${head})`, 'instance', f); return; }
    if (!/^def/.test(head) || !id || (id.t !== 'sym' && id.t !== 'kw')) return;
    const kind = KINDS.find(([r]) => r.test(head))![1];
    const method = kind === 'instance' ? ` ${lines.slice(id.start - 1, f.kids[2]?.end).join(' ').split(id.text).slice(1).join(id.text).trim().split(/\s+(?=\[)|\s{2,}/)[0]}` : '';
    // A keyword is defined under its own name: `(s/def ::user …)`.
    add(split(id.text)[1] + method, kind, f);
    if (kind === 'class') { partOf.set(`->${id.text}`, id.text); partOf.set(`map->${id.text}`, id.text); }
    if (kind === 'interface') for (const m of f.kids.slice(2)) if (m.t === 'list' && m.kids[0]?.t === 'sym') partOf.set(m.kids[0].text, id.text);
  };
  for (const f of parse(text)) collect(f);
  for (const [part, whole] of partOf) if (!info.topNames.has(part)) info.reexports.set(part, { local: whole });
  if (!refs) return info;

  for (const top of tops) {
    const locals = new Set<string>();
    localNames(top, locals);
    const head = headOf(top);
    const visit = (f: Form, kind: RefKind): void => {
      if (f.t === 'quote') return;
      if (f.t === 'sym') {
        const [ns, name] = split(f.text.replace(/#$/, ''));
        if (ns) push(f.start, { name: ns, member: name.replace(/\.$/, ''), kind });
        else if (!locals.has(name)) { const n = name.replace(/\.$/, ''); push(f.start, { name: info.topNames.has(n) ? n : partOf.get(n) ?? n, kind }); }
        return;
      }
      if (f.t === 'kw') {
        // `::alias/name` is a name in another namespace; `::name` one in this.
        const m = /^::(?:([^/]+)\/)?(.+)$/.exec(f.text);
        if (m) push(f.start, m[1] ? { name: m[1], member: `::${m[2]}`, kind: 'uses' } : { name: `::${m[2]}`, kind: 'uses' });
        return;
      }
      f.kids.forEach((k, i) => visit(k, i === 0 && (f.t === 'list' || f.t === 'fn') ? 'calls' : 'uses'));
    };
    top.kids.forEach((k, i) => {
      if (i === 1 && /^def/.test(head)) { if (/^defmethod/.test(head)) visit(k, 'extends'); return; }
      const extending = (/^extend/.test(head) || /^(?:defrecord|deftype)$/.test(head)) && k.t === 'sym';
      visit(k, i === 0 ? 'calls' : extending ? 'extends' : 'uses');
    });
  }
  return info;
}

const nameOf = (path: string): string | null => /^(.*)\.(?:clj[cs]?|bb)$/.exec(path)?.[1].replaceAll('/', '.').replaceAll('_', '-') ?? null;

export const clojure: Language = {
  name: 'clojure',
  ext: /\.(?:clj[cs]?|bb)$/,
  analyze,
  moduleResolver: (ctx) => byModuleName(ctx, nameOf),
  comment: /^\s*;/,
  testFile: /_test\.(?:clj[cs]?|bb)$/,
};
