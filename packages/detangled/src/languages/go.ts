// Go. A package is a directory, whose files see each other's names without importing them,
// and a method is declared outside its type, in any of those files. So names are kept by
// directory (`scope`), and a method is a declaration of its own called `Type.Method`.
import { posix } from 'node:path';
import type { Node } from 'web-tree-sitter';
import type { Decl, DeclKind, FileInfo, Ref, RefKind } from '../symbols.js';
import { bundledParser } from './grammar.js';
import type { Language, ModuleResolver, ResolveContext } from './index.js';

const parser = await bundledParser('go');

const startLine = (n: Node) => n.startPosition.row + 1;
const endLine = (n: Node) => n.endPosition.row + 1;
const kids = (n: Node | null): Node[] => (n?.namedChildren ?? []).filter((c): c is Node => !!c && c.type !== 'comment');
const field = (n: Node | null, name: string): Node | null => n?.childForFieldName(name) ?? null;
const all = (n: Node | null, name: string): Node[] => (n?.childrenForFieldName(name) ?? []).filter((c): c is Node => !!c && c.isNamed);

/** The names a block binds, each with its type where the code around it says what it is. */
class Locals {
  private names = new Map<string, Node | null>();
  constructor(readonly up: Locals | null) {}
  bind(name: string, type: Node | null = null): void { if (name !== '_') this.names.set(name, type); }
  /** undefined when the name is not local */
  get(name: string): Node | null | undefined {
    for (let s: Locals | null = this; s; s = s.up) if (s.names.has(name)) return s.names.get(name);
    return undefined;
  }
}

/** Forms with names of their own; the clauses of a `switch` or `select` each have theirs. */
const BLOCKS = new Set(['block', 'if_statement', 'for_statement', 'expression_switch_statement', 'type_switch_statement', 'expression_case', 'type_case', 'default_case', 'communication_case']);

/** `*T`, `(T)` and `T[int]` are all about `T`. */
function named(t: Node | null | undefined): Node | null {
  while (t) {
    if (t.type === 'type_identifier' || t.type === 'qualified_type') return t;
    t = t.type === 'generic_type' ? field(t, 'type') : t.type === 'pointer_type' || t.type === 'parenthesized_type' ? kids(t)[0] : null;
  }
  return null;
}
const elementOf = (t: Node | null | undefined): Node | null => (t ? field(t, t.type === 'map_type' ? 'value' : 'element') : null);

/** The package name an import path usually has: `x/yaml/v3` and `gopkg.in/yaml.v3` are `yaml`. */
const packageName = (path: string): string => {
  const parts = path.split('/');
  const last = parts.length > 1 && /^v\d+$/.test(parts.at(-1)!) ? parts.at(-2)! : parts.at(-1)!;
  return last.replace(/\.v\d+$/, '').replace(/^go-|-go$/g, '');
};

function analyze(path: string, text: string, refs = true): FileInfo {
  const tree = parser.parse(text);
  if (!tree) throw new Error(`could not parse ${path}`);
  try {
    return read(tree.rootNode, text.split('\n'), refs);
  } finally {
    tree.delete();
  }
}

function read(root: Node, lines: string[], refs: boolean): FileInfo {
  const parts = new Map<string, string>();
  const info: FileInfo = {
    decls: [], topNames: new Set(), imports: new Map(), reexports: new Map(), starExports: [], refsByLine: new Map(), parts,
    open: [{ spec: '.', as: '.', qualified: false, hiding: [] }],
  };
  const add = (name: string, kind: DeclKind, n: Node): Decl => {
    let start = startLine(n);
    while (start > 1 && /^\s*\/\//.test(lines[start - 2])) start--;
    if (start === startLine(n) && start > 1 && /\*\/\s*$/.test(lines[start - 2])) {
      let k = start - 1;
      while (k > 1 && !/^\s*\/\*/.test(lines[k - 1])) k--;
      start = k;
    }
    const d: Decl = { name, top: name, kind, start, end: endLine(n) };
    info.decls.push(d);
    info.topNames.add(name);
    return d;
  };

  const top = kids(root);
  /** What this file says of its own types and functions, to follow `a.b.c()` by. */
  const fieldTypes = new Map<string, Node>();
  const results = new Map<string, Node[]>();
  const resultTypes = (fn: Node): Node[] => {
    const r = field(fn, 'result');
    if (r?.type !== 'parameter_list') return r ? [r] : [];
    return kids(r).flatMap((p) => { const t = field(p, 'type'); return t ? Array<Node>(Math.max(1, all(p, 'name').length)).fill(t) : []; });
  };

  for (const st of top) {
    if (st.type === 'import_declaration') {
      for (const s of st.descendantsOfType('import_spec')) {
        const spec = field(s, 'path')?.text.slice(1, -1);
        const as = field(s, 'name')?.text;
        if (!spec || as === '_') continue;
        if (as === '.') info.open!.push({ spec, as: spec, qualified: false, hiding: [] });
        else info.imports.set(as ?? packageName(spec), { spec, imported: '*' });
      }
    } else if (st.type === 'function_declaration') {
      const name = field(st, 'name')?.text;
      if (!name) continue;
      add(name, 'function', st);
      results.set(name, resultTypes(st));
    } else if (st.type === 'method_declaration') {
      const on = named(field(kids(field(st, 'receiver'))[0] ?? null, 'type'))?.text;
      const name = `${on ? `${on}.` : ''}${field(st, 'name')?.text}`;
      add(name, 'method', st);
      results.set(name, resultTypes(st));
    } else if (st.type === 'type_declaration') {
      const specs = kids(st);
      for (const s of specs) {
        const name = field(s, 'name')?.text;
        const type = field(s, 'type');
        if (!name) continue;
        add(name, type?.type === 'interface_type' ? 'interface' : 'type', specs.length > 1 ? s : st);
        for (const f of type?.type === 'struct_type' ? kids(kids(type)[0] ?? null) : []) {
          const t = field(f, 'type');
          const names = all(f, 'name').map((n) => n.text);
          const embedded = named(t);
          if (!names.length && embedded) names.push((field(embedded, 'name') ?? embedded).text);
          for (const n of names) { parts.set(`${name}.${n}`, name); if (t) fieldTypes.set(`${name}.${n}`, t); }
        }
        for (const m of type?.type === 'interface_type' ? kids(type) : []) {
          const n = m.type === 'method_elem' ? field(m, 'name')?.text : null;
          if (n) { parts.set(`${name}.${n}`, name); results.set(`${name}.${n}`, resultTypes(m)); }
        }
      }
    } else if (st.type === 'const_declaration' || st.type === 'var_declaration') {
      const specs = st.descendantsOfType(['const_spec', 'var_spec']).filter((s): s is Node => !!s && !s.parent!.type.includes('literal'));
      const names = specs.flatMap((s) => all(s, 'name').map((n) => n.text));
      if (st.type === 'const_declaration' && specs.length > 1 && st.descendantsOfType('iota').length) {
        // Counted one from the other, so they are one thing: Go's enum, called by its first name.
        const real = names.filter((n) => n !== '_');
        if (real.length) add(real[0], 'enum', st);
        for (const n of real.slice(1)) parts.set(n, real[0]);
        continue;
      }
      for (const s of specs) {
        const at = specs.length > 1 ? s : st;
        const type = named(field(s, 'type'));
        // `var _ Reader = (*Store)(nil)` is how Go says that Store is a Reader.
        const value = /^\(?&?\(?\*?([\w.]+)/.exec(field(s, 'value')?.text ?? '')?.[1];
        for (const n of all(s, 'name')) {
          if (n.text === '_' && type && value) add(`${value} is ${type.text}`, 'instance', at);
          else add(n.text, 'variable', at);
        }
      }
    }
  }
  if (!refs) return info;

  const push = (n: Node, r: Ref) => {
    const list = info.refsByLine.get(startLine(n));
    if (list) list.push(r); else info.refsByLine.set(startLine(n), [r]);
  };
  const isImport = (n: Node | null, at: Locals): n is Node => n?.type === 'identifier' && info.imports.has(n.text) && at.get(n.text) === undefined;
  /** A reference to member `m` of type `t`: a method, or a field, which is part of `t`. */
  const memberOf = (at: Node, t: Node | null, m: string, kind: RefKind, locals: Locals) => {
    if (t?.type === 'qualified_type') push(at, { name: field(t, 'package')!.text, member: `${field(t, 'name')!.text}.${m}`, kind });
    else if (t && locals.get(t.text) === undefined) push(at, { name: `${t.text}.${m}`, kind });
  };
  /** The types an expression has, as far as this file tells: several for a call. */
  const typesOf = (e: Node | null, at: Locals): (Node | null)[] => {
    if (!e) return [];
    switch (e.type) {
      case 'identifier': return [at.get(e.text) ?? null];
      case 'parenthesized_expression': return typesOf(kids(e)[0] ?? null, at);
      case 'unary_expression': return typesOf(field(e, 'operand'), at);
      case 'composite_literal': case 'type_assertion_expression': case 'type_conversion_expression': return [field(e, 'type')];
      case 'index_expression': return [elementOf(typesOf(field(e, 'operand'), at)[0])];
      case 'selector_expression': {
        const t = named(typesOf(field(e, 'operand'), at)[0]);
        return [(t && fieldTypes.get(`${t.text}.${field(e, 'field')?.text}`)) ?? null];
      }
      case 'call_expression': {
        const f = field(e, 'function');
        if (f?.type === 'identifier' && at.get(f.text) === undefined) {
          if (f.text === 'new' || f.text === 'make') return [kids(field(e, 'arguments'))[0] ?? null];
          return results.get(f.text) ?? [];
        }
        if (f?.type !== 'selector_expression') return [];
        const t = named(typesOf(field(f, 'operand'), at)[0]);
        return (t && results.get(`${t.text}.${field(f, 'field')?.text}`)) ?? [];
      }
    }
    return [];
  };
  const bindParameters = (list: Node | null, into: Locals) => {
    for (const p of kids(list)) for (const n of all(p, 'name')) into.bind(n.text, p.type === 'variadic_parameter_declaration' ? null : field(p, 'type'));
  };
  const typeParameters = (n: Node, into: Locals) => {
    for (const p of kids(field(n, 'type_parameters'))) for (const id of all(p, 'name')) into.bind(id.text);
  };
  const literal = (body: Node | null, type: Node | null, at: Locals): void => {
    const of = named(type);
    const inner = elementOf(type);
    const value = (e: Node) => { const v = kids(e)[0]; if (v?.type === 'literal_value') literal(v, inner, at); else if (v) visit(v, at); };
    for (const e of kids(body)) {
      if (e.type !== 'keyed_element') { value(e); continue; }
      const key = field(e, 'key');
      const k = kids(key)[0];
      if (k?.type === 'identifier' && !inner) memberOf(k, of, k.text, 'uses', at); // a field's name
      else if (key) value(key);
      const v = field(e, 'value');
      if (v) value(v);
    }
  };
  /** Go reads top to bottom: a name is bound from the statement after the one that makes it. */
  const visit = (n: Node, at: Locals, kind: RefKind = 'uses'): void => {
    const each = (nodes: (Node | null)[], s = at) => { for (const c of nodes) if (c) visit(c, s); };
    switch (n.type) {
      case 'import_declaration': case 'package_clause': return;
      case 'identifier':
        // `_ = x` names nothing, though a function can be called `_`.
        if (n.text !== '_' && at.get(n.text) === undefined && !info.imports.has(n.text)) push(n, { name: n.text, kind });
        return;
      case 'type_identifier':
        if (at.get(n.text) === undefined) push(n, { name: n.text, kind: kind === 'uses' ? 'uses-type' : kind });
        return;
      case 'qualified_type':
        push(n, { name: field(n, 'package')!.text, member: field(n, 'name')!.text, kind: kind === 'uses' ? 'uses-type' : kind });
        return;
      case 'generic_type': { const t = field(n, 'type'); if (t) visit(t, at, kind); each(all(n, 'type_arguments')); return; }
      case 'pointer_type': case 'parenthesized_type': case 'parenthesized_expression': case 'type_elem':
        for (const c of kids(n)) visit(c, at, kind);
        return;
      case 'selector_expression': {
        const on = field(n, 'operand');
        const m = field(n, 'field');
        if (!on || !m) return;
        if (isImport(on, at)) { push(m, { name: on.text, member: m.text, kind }); return; }
        memberOf(m, named(typesOf(on, at)[0]), m.text, kind, at);
        visit(on, at);
        return;
      }
      case 'call_expression': { const f = field(n, 'function'); if (f) visit(f, at, 'calls'); each([field(n, 'type_arguments'), field(n, 'arguments')]); return; }
      case 'type_conversion_expression': { const t = field(n, 'type'); if (t) visit(t, at, 'calls'); each([field(n, 'operand')]); return; }
      case 'composite_literal': { const t = field(n, 'type'); if (t) visit(t, at); literal(field(n, 'body'), t, at); return; }
      case 'field_declaration': { const t = field(n, 'type'); if (t) visit(t, at, all(n, 'name').length ? 'uses' : 'extends'); } return;
      case 'interface_type':
        for (const c of kids(n)) visit(c, at, c.type === 'type_elem' ? 'extends' : 'uses');
        return;
      case 'function_declaration': case 'method_declaration': case 'func_literal': {
        const own = new Locals(at);
        const receiver = field(n, 'receiver');
        // `func (s *Store[T])` names its type parameters there.
        for (const t of receiver?.descendantsOfType('type_arguments') ?? []) for (const id of t?.descendantsOfType('type_identifier') ?? []) if (id) own.bind(id.text);
        typeParameters(n, own);
        each([receiver, field(n, 'type_parameters'), field(n, 'parameters'), field(n, 'result')], own);
        bindParameters(receiver, own);
        bindParameters(field(n, 'parameters'), own);
        if (field(n, 'result')?.type === 'parameter_list') bindParameters(field(n, 'result'), own);
        each([field(n, 'body')], own);
        return;
      }
      case 'type_spec': case 'type_alias': {
        const own = new Locals(at);
        typeParameters(n, own);
        if (at.up) at.bind(field(n, 'name')?.text ?? '_');
        each([field(n, 'type_parameters'), field(n, 'type')], own);
        return;
      }
      case 'parameter_declaration': case 'variadic_parameter_declaration': case 'type_parameter_declaration': case 'method_elem':
        each(kids(n).filter((c) => c.type !== 'identifier' && c.type !== 'field_identifier'));
        return;
      case 'var_spec': case 'const_spec': {
        const type = field(n, 'type');
        const value = field(n, 'value');
        const is = all(n, 'name')[0]?.text === '_' ? 'extends' : 'uses';
        if (type) visit(type, at, is);
        each([value]);
        if (at.up) {
          const values = kids(value);
          const types = values.length === 1 ? typesOf(values[0], at) : values.map((v) => typesOf(v, at)[0] ?? null);
          all(n, 'name').forEach((id, i) => at.bind(id.text, type ?? types[i] ?? null));
        }
        return;
      }
      case 'short_var_declaration': case 'range_clause': case 'receive_statement': {
        const left = field(n, 'left');
        const right = field(n, 'right');
        each([right]);
        const declares = n.type === 'short_var_declaration' || n.children.some((c) => c?.type === ':=');
        if (!declares) { each([left]); return; }
        const values = right?.type === 'expression_list' ? kids(right) : right ? [right] : [];
        const types = n.type === 'range_clause' ? [null, elementOf(typesOf(values[0] ?? null, at)[0])]
          : values.length === 1 ? typesOf(values[0], at) : values.map((v) => typesOf(v, at)[0] ?? null);
        kids(left).forEach((id, i) => { if (id.type === 'identifier') at.bind(id.text, types[i] ?? null); });
        return;
      }
      case 'type_switch_statement': {
        const own = new Locals(at);
        each([field(n, 'initializer'), field(n, 'value')], own);
        const alias = kids(field(n, 'alias'))[0]?.text;
        for (const c of kids(n)) {
          if (c.type !== 'type_case' && c.type !== 'default_case') continue;
          const inner = new Locals(own);
          const types = all(c, 'type');
          if (alias) inner.bind(alias, types.length === 1 ? types[0] : null);
          each(kids(c), inner);
        }
        return;
      }
    }
    each(kids(n), BLOCKS.has(n.type) ? new Locals(at) : at);
  };
  const file = new Locals(null);
  for (const st of top) visit(st, file);
  return info;
}

/** Imports of the repo's own modules, by the `module` line of each go.mod. */
function moduleResolver(ctx: ResolveContext): ModuleResolver {
  let known: { modules: { path: string; dir: string }[]; first: Map<string, string> } | null = null;
  const load = () => {
    const first = new Map<string, string>();
    const modules: { path: string; dir: string }[] = [];
    for (const f of ctx.files()) {
      if (/(?:^|\/)vendor\//.test(f)) continue;
      const dir = posix.dirname(f);
      if (f.endsWith('.go')) { if (!first.has(dir)) first.set(dir, f); }
      else if (posix.basename(f) === 'go.mod') {
        const path = /^\s*module\s+"?([^\s"]+)/m.exec(ctx.read(f) ?? '')?.[1];
        if (path) modules.push({ path, dir });
      }
    }
    modules.sort((a, b) => b.path.length - a.path.length);
    return { modules, first };
  };
  return {
    resolveModule(from, spec) {
      if (spec === '.') return from;
      const { modules, first } = (known ??= load());
      for (const m of modules) {
        if (spec !== m.path && !spec.startsWith(`${m.path}/`)) continue;
        const hit = first.get(posix.join(m.dir, spec.slice(m.path.length)));
        if (hit) return hit;
      }
      return null;
    },
  };
}

export const go: Language = {
  name: 'go',
  ext: /\.go$/,
  analyze,
  moduleResolver,
  scope: (path) => posix.dirname(path),
  comment: /^\s*(?:\/\/|\/\*|\*\/|\*\s)/,
  testFile: /_test\.go$/,
};
