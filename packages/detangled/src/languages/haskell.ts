import type { Node, Parser } from 'web-tree-sitter';
import type { Decl, DeclKind, FileInfo, Ref, RefKind } from '../symbols.js';
import { remoteParser, type RemoteGrammar } from './grammar.js';
import type { Language } from './index.js';
import { byModuleName } from './modulename.js';

const GRAMMAR: RemoteGrammar = {
  name: 'haskell',
  url: 'https://unpkg.com/tree-sitter-haskell@0.23.1/tree-sitter-haskell.wasm',
  sha256: '37a6b07b1a838d02ffb4f4c2a06863637a8efe48432d60a275f50f1d08f1092c',
  size: '3.8 MB',
};
let parser: Parser | null = null;

const startLine = (n: Node) => n.startPosition.row + 1;
const endLine = (n: Node) => (n.endPosition.column === 0 && n.endPosition.row > n.startPosition.row ? n.endPosition.row : n.endPosition.row + 1);
const moduleName = (n: Node | null) => (n?.text ?? '').replace(/\s/g, '').replace(/\.$/, '');
/** `(<+>)` and `<+>` are one name. */
const bare = (text: string) => text.replace(/^\(\s*|\s*\)$/g, '').replace(/^`|`$/g, '');

function* fields(n: Node): Generator<[Node, string]> {
  for (let i = 0; i < n.childCount; i++) {
    const c = n.child(i);
    if (c?.isNamed) yield [c, n.fieldNameForChild(i) ?? ''];
  }
}

const TYPES: Record<string, DeclKind> = {
  data_type: 'type', newtype: 'type', type_synomym: 'type', type_family: 'type', data_family: 'type',
  type_instance: 'instance', data_instance: 'instance', class: 'interface', instance: 'instance', derive_instance: 'instance', deriving_instance: 'instance',
};
const CLAUSE = new Set(['function', 'bind']);

/** The names a pattern binds. A view pattern's function and a record's field names refer. */
function patternNames(n: Node, into: Set<string>): void {
  if (n.type === 'variable') { into.add(n.text); return; }
  if (n.type === 'field_name' || n.type === 'signature') {
    const p = n.type === 'signature' ? n.childForFieldName('pattern') ?? n.namedChildren[0] : null;
    if (p) patternNames(p, into);
    return;
  }
  for (const [c, f] of fields(n)) if (!(n.type === 'view_pattern' && f === 'expression')) patternNames(c, into);
}

/** The name a function or value clause defines, and the arguments an infix one takes. */
function clauseName(n: Node): { name: string | null; args: Node[] } {
  const name = n.childForFieldName('name');
  if (name) return { name: bare(name.text), args: [] };
  // Only a function's: in `x <- f $ y` the infix is the value.
  const infix = n.type === 'function' ? n.namedChildren.find((c) => c?.type === 'infix') : null;
  if (!infix) return { name: null, args: [] };
  const args = [infix.childForFieldName('left_operand'), infix.childForFieldName('right_operand')].filter((c): c is Node => !!c);
  return { name: bare(infix.childForFieldName('operator')?.text ?? ''), args };
}

/** Every name bound anywhere inside one clause: arguments, `where`, `let`, `<-`, lambdas.
 *  Taken as local to the whole clause, which is wrong only where a name is shadowed. */
function localNames(clause: Node, into: Set<string>, top = true): void {
  if (CLAUSE.has(clause.type)) {
    const { name, args } = clauseName(clause);
    if (name && !top) into.add(name);
    for (const a of args) patternNames(a, into);
  }
  for (const [c, f] of fields(clause)) {
    if (f === 'pattern' || f === 'patterns') patternNames(c, into);
    localNames(c, into, false);
  }
}

function analyze(path: string, text: string, refs = true): FileInfo {
  if (!parser) throw new Error('the haskell grammar is not loaded');
  const tree = parser.parse(text);
  if (!tree) throw new Error(`could not parse ${path}`);
  try {
    return read(tree.rootNode, text.split('\n'), refs);
  } finally {
    tree.delete();
  }
}

function read(root: Node, lines: string[], refs: boolean): FileInfo {
  const info: FileInfo = {
    decls: [], topNames: new Set(), imports: new Map(), reexports: new Map(), starExports: [], open: [], refsByLine: new Map(),
  };
  /** A constructor, a field or a class method, and the declaration it is part of. */
  const partOf = new Map<string, string>();
  const byName = new Map<string, Decl>();

  /** The comment lines straight above a declaration are its own. */
  const withDoc = (start: number): number => {
    let s = start;
    while (s > 1 && /^\s*--/.test(lines[s - 2])) s--;
    if (s === start && s > 1 && /-\}\s*$/.test(lines[s - 2])) {
      let k = s - 1;
      while (k >= 1 && !/^\s*\{-/.test(lines[k - 1])) k--;
      if (k >= 1 && !/^\s*\{-#/.test(lines[k - 1])) s = k;
    }
    return s;
  };
  const add = (name: string, kind: DeclKind, n: Node): void => {
    const had = byName.get(name);
    if (had) {
      // A signature and the equations under it are one declaration.
      had.end = Math.max(had.end, endLine(n));
      if (kind === 'function') had.kind = kind;
      return;
    }
    const d: Decl = { name, top: name, kind, start: withDoc(startLine(n)), end: endLine(n) };
    byName.set(name, d);
    info.decls.push(d);
    info.topNames.add(name);
  };

  const aliases = new Map<string, string[]>();
  for (const im of root.namedChildren.find((c) => c?.type === 'imports')?.namedChildren ?? []) {
    if (im?.type !== 'import') continue;
    const spec = moduleName(im.childForFieldName('module'));
    const as = moduleName(im.childForFieldName('alias')) || spec;
    const list = im.childForFieldName('names');
    const names = (list?.namedChildren ?? []).flatMap((c) => {
      const id = c?.childForFieldName('name') ?? c?.childForFieldName('type') ?? c?.namedChildren[0];
      return id ? [{ name: bare(id.text), line: startLine(id) }] : [];
    });
    const hiding = /\bhiding\b/.test(im.text.slice(0, list ? list.startIndex - im.startIndex : undefined));
    const qualified = im.children.some((c) => c?.type === 'qualified');
    info.open!.push({ spec, as, qualified, hiding: hiding ? names.map((n) => n.name) : [] });
    aliases.set(as, [...(aliases.get(as) ?? []), spec]);
    if (hiding) continue;
    for (const { name, line } of names) {
      if (!qualified) info.imports.set(name, { spec, imported: name });
      if (refs) push(line, { name, kind: 'imports', from: { spec, imported: name } });
    }
  }
  for (const ex of root.namedChildren.find((c) => c?.type === 'header')?.childForFieldName('exports')?.namedChildren ?? []) {
    if (ex?.type === 'module_export') info.starExports.push(...(aliases.get(moduleName(ex.childForFieldName('module'))) ?? []));
    // An imported name in the export list is re-exported.
    const id = ex?.childForFieldName('variable') ?? ex?.childForFieldName('type') ?? ex?.childForFieldName('operator');
    const from = id && info.imports.get(bare(id.text));
    if (from) info.reexports.set(bare(id.text), from);
  }

  const decls = (root.namedChildren.find((c) => c?.type === 'declarations')?.namedChildren ?? []).filter((c): c is Node => !!c);
  for (const d of decls) {
    const kind = TYPES[d.type];
    if (kind === 'instance') {
      const head = d.text.split(/\bwhere\b/)[0].replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim();
      add(head.replace(/^deriving (?:(?:stock|newtype|anyclass) )?/, '').replace(/^(?:type|data|newtype) /, '').replace(/^instance (?:.*=> ?)?/, ''), kind, d);
    } else if (kind) {
      const name = d.childForFieldName('name')?.text;
      if (!name) continue;
      add(name, kind, d);
      const constructors = d.childForFieldName('constructors') ?? d.childForFieldName('constructor');
      for (const c of constructors?.descendantsOfType(['constructor', 'field_name', 'constructor_operator']) ?? []) if (c) partOf.set(bare(c.text), name);
      for (const s of d.childForFieldName('declarations')?.namedChildren ?? []) {
        if (s?.type !== 'signature') continue;
        for (const id of [s.childForFieldName('name'), ...(s.childForFieldName('names')?.namedChildren ?? [])]) if (id) partOf.set(bare(id.text), name);
      }
    } else if (d.type === 'signature') {
      const type = /->/.test(d.childForFieldName('type')?.text ?? '') ? 'function' : 'variable';
      for (const id of [d.childForFieldName('name'), ...(d.childForFieldName('names')?.namedChildren ?? [])]) if (id) add(bare(id.text), type, d);
    } else if (CLAUSE.has(d.type)) {
      const { name } = clauseName(d);
      if (name) add(name, d.type === 'function' ? 'function' : 'variable', d);
      else {
        const bound = new Set<string>();
        const p = d.childForFieldName('pattern');
        if (p) patternNames(p, bound);
        for (const b of bound) add(b, 'variable', d);
      }
    } else if (d.type === 'pattern_synonym') {
      const c = d.descendantsOfType('constructor')[0];
      if (c) add(c.text, 'function', d);
    }
  }
  for (const [part, whole] of partOf) if (!info.topNames.has(part)) info.reexports.set(part, { local: whole });
  if (!refs) return info;

  function push(ln: number, r: Ref): void {
    const list = info.refsByLine.get(ln);
    if (list) list.push(r); else info.refsByLine.set(ln, [r]);
  }
  const refer = (n: Node, kind: RefKind, locals: Set<string>): void => {
    if (n.type === 'qualified') {
      const id = n.childForFieldName('id');
      if (id) push(startLine(n), { name: moduleName(n.childForFieldName('module')), member: bare(id.text), kind });
      return;
    }
    const name = bare(n.text);
    if (locals.has(name)) return;
    push(startLine(n), { name: info.topNames.has(name) ? name : partOf.get(name) ?? name, kind });
  };
  const inType = (n: Node, locals: Set<string>, kind: RefKind = 'uses-type'): void => {
    if (n.type === 'name' || n.type === 'qualified') { refer(n, kind, locals); return; }
    for (const [c] of fields(n)) inType(c, locals, kind);
  };
  /** Whether `n` is what is being applied: `f x`, `f $ x`, `x & f`, or an operator. */
  const called = (n: Node): boolean => {
    let c = n;
    let p = n.parent;
    while (p?.type === 'apply' && p.childForFieldName('function')?.id === c.id) { c = p; p = p.parent; if (p?.type !== 'apply') return true; }
    if (p?.type !== 'infix') return c.id !== n.id;
    if (p.childForFieldName('operator')?.id === c.id) return true;
    return p.childForFieldName('left_operand')?.id === c.id && /^(?:\$!?|\.|<\$>|<\$!>|<\*>|=<<|<=<)$/.test(p.childForFieldName('operator')?.text ?? '');
  };
  const visit = (n: Node, locals: Set<string>, pattern = false): void => {
    switch (n.type) {
      case 'variable': case 'constructor': case 'operator': case 'constructor_operator': case 'qualified':
        refer(n, !pattern && called(n) ? 'calls' : 'uses', locals);
        return;
      case 'name': refer(n, 'uses-type', locals); return;
      case 'type_application': inType(n, locals); return;
      case 'comment': case 'haddock': case 'pragma': return;
    }
    for (const [c, f] of fields(n)) {
      if (f === 'type') inType(c, locals);
      else if ((CLAUSE.has(n.type) || n.type === 'signature') && (f === 'name' || f === 'names')) continue;
      else visit(c, locals, pattern || f === 'pattern' || f === 'patterns');
    }
  };
  const clause = (d: Node) => { const own = new Set<string>(); localNames(d, own); visit(d, own); };
  const none = new Set<string>();
  for (const d of decls) {
    const kind = TYPES[d.type];
    if (!kind) { clause(d); continue; }
    for (const [c, f] of fields(d)) {
      if (f === 'name') { if (kind === 'instance') inType(c, none, 'extends'); }
      else if (f === 'context') inType(c, none, kind === 'interface' ? 'extends' : 'uses-type');
      else if (f === 'declarations') for (const s of c.namedChildren) { if (s) { if (s.type === 'signature') inType(s, none); else clause(s); } }
      else inType(c, none);
    }
  }
  return info;
}

/** `src/Data/Foo.hs` is `Data.Foo`: the capitalised end of the path. */
const nameOf = (path: string): string | null => /((?:^|\/)[A-Z][\w']*(?:\/[A-Z][\w']*)*)\.hs$/.exec(path)?.[1].replace(/^\//, '').replaceAll('/', '.') ?? null;

export const haskell: Language = {
  name: 'haskell',
  ext: /\.hs$/,
  prepare: async () => { parser ??= await remoteParser(GRAMMAR); },
  analyze,
  moduleResolver: (ctx) => byModuleName(ctx, nameOf),
  comment: /^\s*(?:--(?![!#$%&*+./<=>?@\\^|~])|\{-|-\}\s*$)/,
  testFile: /(?:Spec|Tests?)\.hs$/,
};
