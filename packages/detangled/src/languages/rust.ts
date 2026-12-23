// Rust. A file is a module, reached by its path from the crate's root; a type's methods are
// in `impl` blocks, which can be in any file of the crate. So a method says which type it is
// on (`members`), and the graph finds that type as it would for any other use of it.
import { posix } from 'node:path';
import type { Node, Parser } from 'web-tree-sitter';
import type { Binding, Decl, DeclKind, FileInfo, Ref, RefKind } from '../symbols.js';
import { remoteParser, type RemoteGrammar } from './grammar.js';
import type { Language, ModuleResolver, ResolveContext } from './index.js';

const GRAMMAR: RemoteGrammar = {
  name: 'rust',
  url: 'https://unpkg.com/tree-sitter-rust@0.24.0/tree-sitter-rust.wasm',
  sha256: 'f65f354215611fd94ad34134b3427eb3d58cbb745df7b6509ba722184db73d57',
  size: '1.1 MB',
};
let parser: Parser | null = null;

const startLine = (n: Node) => n.startPosition.row + 1;
const endLine = (n: Node) => (n.endPosition.column === 0 && n.endPosition.row > n.startPosition.row ? n.endPosition.row : n.endPosition.row + 1);
const isComment = (n: Node) => n.type === 'line_comment' || n.type === 'block_comment';
const kids = (n: Node | null): Node[] => (n?.namedChildren ?? []).filter((c): c is Node => !!c && !isComment(c));
const field = (n: Node | null, name: string): Node | null => n?.childForFieldName(name) ?? null;
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A type as far as following a value needs it: its path, and what it is generic over. */
interface Ty { path: string[]; args: Ty[] }
/** What a local name stands for: a value, of a type or not; or, for a `use`, a path; or a
 *  type parameter, with the path of the trait that bounds it. */
interface Local { type?: Ty | null; path?: string[]; parameter?: boolean }

class Locals {
  private names = new Map<string, Local>();
  constructor(readonly up: Locals | null) {}
  bind(name: string, is: Local = {}): void { this.names.set(name, is); }
  get(name: string): Local | undefined { return this.names.get(name) ?? this.up?.get(name); }
}

const SCOPES = new Set(['block', 'if_expression', 'while_expression', 'for_expression', 'match_arm']);
/** Read through without a word: `Arc<Store>` is used as a `Store`. */
const POINTERS = new Set(['Box', 'Arc', 'Rc', 'Cow', 'Pin', 'Ref', 'RefMut', 'MutexGuard']);
const PATHS = new Set(['identifier', 'type_identifier', 'scoped_identifier', 'scoped_type_identifier', 'self', 'crate', 'super']);

/** `a::b::<T>::C` as its names, or null when it starts with something else (`<T as X>::y`). */
function pathOf(n: Node | null): string[] | null {
  if (!n) return null;
  if (n.type === 'generic_type') return pathOf(field(n, 'type'));
  if (n.type === 'generic_function') return pathOf(field(n, 'function'));
  if (n.type === 'scoped_identifier' || n.type === 'scoped_type_identifier') {
    const path = field(n, 'path');
    const before = path ? pathOf(path) : [];
    return before && [...before, field(n, 'name')!.text];
  }
  return PATHS.has(n.type) ? [n.text.replace(/^r#/, '')] : null;
}

function typeOf(n: Node | null, self: Ty | null): Ty | null {
  if (!n) return null;
  if (n.type === 'reference_type' || n.type === 'pointer_type') return typeOf(field(n, 'type'), self);
  if (n.type === 'dynamic_type' || n.type === 'abstract_type') return typeOf(field(n, 'trait'), self);
  if (n.type === 'bounded_type' || n.type === 'parenthesized_type') return typeOf(kids(n)[0] ?? null, self);
  const path = pathOf(n);
  if (!path) return null;
  if (path[0] === 'Self') return path.length === 1 ? self : null;
  const args = n.type === 'generic_type' ? kids(field(n, 'type_arguments')).filter((c) => c.type !== 'lifetime').map((c) => typeOf(c, self) ?? { path: [], args: [] }) : [];
  return POINTERS.has(path.at(-1)!) && args.length ? args.at(-1)! : { path, args };
}

/** The paths a `use` brings in, with the names it gives them; a glob's name is `*`. */
function useLeaves(n: Node | null, before: string[] = []): { path: string[]; as: string; at: Node }[] {
  if (!n) return [];
  if (n.type === 'use_list') return kids(n).flatMap((c) => useLeaves(c, before));
  if (n.type === 'scoped_use_list') return useLeaves(field(n, 'list'), [...before, ...(pathOf(field(n, 'path')) ?? [])]);
  if (n.type === 'use_wildcard') return [{ path: [...before, ...(pathOf(kids(n)[0] ?? null) ?? [])], as: '*', at: n }];
  if (n.type === 'use_as_clause') return useLeaves(field(n, 'path'), before).map((l) => ({ ...l, as: field(n, 'alias')!.text }));
  const own = pathOf(n);
  if (!own) return [];
  // `fmt::{self, Display}`: `self` is `fmt`.
  const path = n.type === 'self' && before.length ? before : [...before, ...own];
  return [{ path, as: path.at(-1)!, at: n }];
}

/** A path ends in an item of a module (`a::b::load`, `a::Store`), or in part of a type
 *  (`a::Store::open`, `a::Kind::Large`). Types are capitalised; the compiler warns if not. */
function split(path: string[]): { item: string[]; member?: string } {
  const t = path.findIndex((s) => /^[A-Z]/.test(s));
  return t < 0 || t === path.length - 1 ? { item: path } : { item: path.slice(0, t + 1), member: path[t + 1] };
}
const bindingOf = (item: string[]): Binding => ({ spec: item.slice(0, -1).join('::') || 'self', imported: item.at(-1)! });

function analyze(path: string, text: string, refs = true): FileInfo {
  if (!parser) throw new Error('the rust grammar is not loaded');
  const tree = parser.parse(text);
  if (!tree) throw new Error(`could not parse ${path}`);
  try {
    return read(tree.rootNode, refs);
  } finally {
    tree.delete();
  }
}

/** A module written inside the file: the prefix its names get here, and what it imports. */
interface Module { prefix: string; depth: number; names: Locals; test: boolean }

function read(root: Node, refs: boolean): FileInfo {
  const info: FileInfo = {
    decls: [], topNames: new Set(), imports: new Map(), reexports: new Map(), starExports: [], open: [], refsByLine: new Map(), members: [],
  };
  /** What this file says of its own types and functions, to follow `a.b.c()` by. */
  const fields = new Map<string, Ty | null>();
  const results = new Map<string, Ty | null>();
  const mods = new Set<string>();
  const impls: (() => void)[] = [];

  /** The attributes and comments straight above an item are its own. */
  const above = (n: Node): { start: number; attributes: string } => {
    let start = startLine(n);
    let attributes = '';
    for (let p = n.previousNamedSibling; p; p = p.previousNamedSibling) {
      if (p.type !== 'attribute_item' && !isComment(p)) break;
      if (endLine(p) < start - 1 || p.text.startsWith('//!')) break;
      if (p.previousNamedSibling && endLine(p.previousNamedSibling) === startLine(p) && isComment(p)) break;
      start = startLine(p);
      if (p.type === 'attribute_item') attributes += p.text;
    }
    return { start, attributes };
  };
  const isTest = (attributes: string) => /#\[(?:cfg\(test\)|cfg\(all\(test\b|(?:\w+::)*test\b|rstest)/.test(attributes);

  const add = (name: string, kind: DeclKind, n: Node, m: Module, parent?: Decl): Decl => {
    const { start, attributes } = above(n);
    const full = parent ? `${parent.name}.${name}` : m.prefix + name;
    const d: Decl = { name: full, top: parent ? parent.top : full, kind, start, end: endLine(n), parent };
    if (m.test || isTest(attributes)) d.test = true;
    info.decls.push(d);
    if (!parent) info.topNames.add(full);
    return d;
  };

  /** Items in the order written, each with the module it is in and the type it is on. */
  const work: { n: Node; m: Module; self: Ty | null }[] = [];

  const items = (nodes: Node[], m: Module): void => {
    for (const n of nodes) {
      const name = field(n, 'name')?.text ?? '';
      work.push({ n, m, self: null });
      switch (n.type) {
        case 'use_declaration':
          for (const { path, as } of useLeaves(field(n, 'argument'))) {
            // In a module inside the file, `super` is the file.
            const full = m.depth && path[0] === 'super' ? path.slice(1) : path;
            if (as === '*') {
              if (!full.length) continue;
              info.open!.push({ spec: full.join('::'), as: '', qualified: false, hiding: [], types: true });
              if (!m.depth) info.starExports.push(full.join('::'));
            } else if (as !== '_') {
              m.names.bind(as, { path: full });
              const { item, member } = split(full);
              if (!m.depth && !member) info.reexports.set(as, bindingOf(item));
            }
          }
          break;
        case 'mod_item': {
          const body = field(n, 'body');
          if (!body) { mods.add(name); break; }
          work.pop();
          const test = m.test || isTest(above(n).attributes);
          items(kids(body), { prefix: `${m.prefix}${name}.`, depth: m.depth + 1, names: new Locals(m.names), test });
          break;
        }
        case 'function_item': case 'function_signature_item':
          add(name, 'function', n, m);
          results.set(m.prefix + name, typeOf(field(n, 'return_type'), null));
          break;
        case 'struct_item': case 'union_item': {
          add(name, 'type', n, m);
          const body = field(n, 'body');
          const self: Ty = { path: [name], args: [] };
          work.at(-1)!.self = self;
          if (body?.type === 'field_declaration_list') for (const f of kids(body)) fields.set(`${name}.${field(f, 'name')?.text}`, typeOf(field(f, 'type'), self));
          else body?.childrenForFieldName('type').forEach((t, i) => fields.set(`${name}.${i}`, typeOf(t, self)));
          break;
        }
        case 'enum_item': add(name, 'enum', n, m); work.at(-1)!.self = { path: [name], args: [] }; break;
        case 'type_item': add(name, 'type', n, m); break;
        case 'const_item': case 'static_item': add(name, 'variable', n, m); break;
        case 'macro_definition': add(name, 'macro', n, m); break;
        case 'trait_item': {
          const d = add(name, 'interface', n, m);
          const self: Ty = { path: [name], args: [] };
          work.at(-1)!.self = self;
          for (const f of kids(field(n, 'body'))) {
            const member = field(f, 'name')?.text;
            if (!member) continue;
            impls.push(() => info.members!.push({ on: refTo([name], m), member, decl: d }));
            results.set(`${name}.${member}`, typeOf(field(f, 'return_type'), self));
          }
          break;
        }
        case 'impl_item': {
          const type = typeOf(field(n, 'type'), null);
          const trait = field(n, 'trait');
          const label = type?.path.at(-1) ?? flat(field(n, 'type')?.text ?? '');
          work.at(-1)!.self = type;
          // A trait's impl is one thing when it is new, and read by method when it changes.
          const whole = trait ? add(`${flat(trait.text)} for ${flat(field(n, 'type')!.text)}`, 'instance', n, m) : undefined;
          const own: Decl[] = [];
          for (const f of kids(field(n, 'body'))) {
            const member = field(f, 'name')?.text;
            if (!member) continue;
            const kind: DeclKind = f.type === 'function_item' ? 'method' : 'property';
            const d = whole ? add(member, kind, f, m, whole) : add(`${label}.${member}`, kind, f, m);
            own.push(d);
            if (type) impls.push(() => info.members!.push({ on: refTo(type.path, m), member, decl: d }));
            if (f.type === 'function_item') results.set(`${label}.${member}`, typeOf(field(f, 'return_type'), type));
          }
          if (whole) break;
          // The lines around the methods go with the first and the last of them.
          if (own.length) { own[0].start = above(n).start; own.at(-1)!.end = endLine(n); }
          else add(`impl ${label}`, 'instance', n, m);
          break;
        }
        case 'expression_statement': case 'macro_invocation': {
          const call = n.type === 'macro_invocation' ? n : kids(n)[0];
          if (call?.type === 'macro_invocation') add(`${field(call, 'macro')?.text}!`, 'macro', n, m);
          break;
        }
      }
    }
  };

  /** A path as a reference: through the `use` that gives its first name, if one does. */
  function refTo(path: string[], m: Module, at: Locals = m.names): Pick<Ref, 'name' | 'member' | 'from'> {
    const bound = at.get(path[0]);
    // A type parameter stands for its trait, which may itself have come from a `use`.
    if (bound?.parameter && bound.path) return refTo([...bound.path, ...path.slice(1)], m, m.names);
    const local = bound?.path;
    let full = local ? [...local, ...path.slice(1)] : path;
    if (m.depth && full[0] === 'super' && !local) full = full.slice(1);
    if (full.length > 1 && mods.has(full[0])) full = ['self', ...full];
    const { item, member } = split(full);
    const name = item.at(-1) ?? '';
    if (item.length > 1) return { name, member, from: bindingOf(item) };
    for (let p = m.prefix; p; p = p.replace(/[^.]+\.$/, '')) if (info.topNames.has(p + name)) return { name: p + name, member };
    return { name, member };
  }
  const file: Module = { prefix: '', depth: 0, names: new Locals(null), test: false };
  items(kids(root), file);
  // Only now: an impl can come before the `use` that brings in its type.
  for (const f of impls) f();
  if (!refs) return info;

  const push = (n: Node, r: Ref) => {
    const list = info.refsByLine.get(startLine(n));
    if (list) list.push(r); else info.refsByLine.set(startLine(n), [r]);
  };

  for (const { n: item, m, self } of work) {
    const refer = (n: Node, path: string[] | null, kind: RefKind, at: Locals, exact?: { member: string }) => {
      if (!path?.length) return;
      if (path[0] === 'Self') { if (!self) return; path = [...self.path, ...path.slice(1)]; }
      const local = at.get(path[0]);
      if (local && !local.path && path.length === 1 && !exact) return; // a variable
      if (local?.parameter && (!local.path || (path.length === 1 && !exact))) return;
      const r = refTo(path, m, at);
      if (!r.name || r.name === 'self' || r.name === 'crate' || r.name === 'super') return;
      push(n, { ...r, kind, ...(exact ? { member: exact.member, exact: true } : {}) });
    };
    const inner = (t: Ty | null): Ty | null => (t && /^(?:Option|Result)$/.test(t.path.at(-1) ?? '') ? t.args[0] ?? null : t);
    const keyOf = (t: Ty | null, member: string) => (t?.path.length ? `${t.path.at(-1)}.${member}` : '');
    const typeOfExpr = (e: Node | null, at: Locals): Ty | null => {
      if (!e) return null;
      switch (e.type) {
        case 'self': return self;
        case 'identifier': return at.get(e.text)?.type ?? null;
        case 'reference_expression': return typeOfExpr(field(e, 'value'), at);
        case 'parenthesized_expression': case 'unary_expression': case 'await_expression': return typeOfExpr(kids(e)[0] ?? null, at);
        case 'try_expression': return inner(typeOfExpr(kids(e)[0] ?? null, at));
        case 'struct_expression': return typeOf(field(e, 'name'), self);
        case 'type_cast_expression': return typeOf(field(e, 'type'), self);
        case 'field_expression': return fields.get(keyOf(typeOfExpr(field(e, 'value'), at), field(e, 'field')!.text)) ?? null;
        case 'call_expression': {
          const f = field(e, 'function');
          if (f?.type === 'field_expression') {
            const on = typeOfExpr(field(f, 'value'), at);
            const name = field(f, 'field')!.text;
            if (/^(?:clone|as_ref|as_mut|as_deref|to_owned|borrow|borrow_mut)$/.test(name)) return on;
            if (/^(?:unwrap\w*|expect)$/.test(name)) return inner(on);
            return results.get(keyOf(on, name)) ?? null;
          }
          let path = pathOf(f);
          if (!path) return null;
          if (path[0] === 'Self') path = self ? [...self.path, ...path.slice(1)] : path;
          const { item: it, member } = split(path);
          if (!member) return path.length === 1 ? results.get(m.prefix + path[0]) ?? results.get(path[0]) ?? null : null;
          // By custom these make the type they are called on.
          return results.get(`${it.at(-1)}.${member}`) ?? (/^(?:new|default)$/.test(member) ? { path: it, args: [] } : null);
        }
      }
      return null;
    };
    /** Binds what a pattern names. A capitalised name in one is a constant or a variant. */
    const bindPattern = (p: Node | null, at: Locals, type: Ty | null = null): void => {
      if (!p) return;
      switch (p.type) {
        case 'identifier':
          if (/^[A-Z]/.test(p.text)) refer(p, [p.text], 'uses', at); else at.bind(p.text, { type });
          return;
        case 'scoped_identifier': refer(p, pathOf(p), 'uses', at); return;
        case 'tuple_struct_pattern': {
          const t = field(p, 'type');
          refer(p, pathOf(t), 'uses', at);
          const some = /^(?:Some|Ok)$/.test(t?.text ?? '') ? inner(type) : null;
          for (const c of kids(p)) if (c.id !== t?.id) bindPattern(c, at, some);
          return;
        }
        case 'struct_pattern': {
          const t = field(p, 'type');
          refer(p, pathOf(t), 'uses', at);
          for (const c of kids(p)) {
            if (c.type !== 'field_pattern') continue;
            const sub = field(c, 'pattern');
            const name = field(c, 'name')!.text;
            if (sub) bindPattern(sub, at); else at.bind(name, { type: fields.get(keyOf(typeOf(t, self), name)) ?? null });
          }
          return;
        }
        case 'match_pattern': {
          const condition = field(p, 'condition');
          for (const c of kids(p)) if (c.id !== condition?.id) bindPattern(c, at, type);
          if (condition) visit(condition, at);
          return;
        }
        case 'reference_pattern': case 'mut_pattern': case 'ref_pattern': case 'captured_pattern': case 'or_pattern':
          for (const c of kids(p)) bindPattern(c, at, type);
          return;
      }
      for (const c of kids(p)) bindPattern(c, at);
    };
    const typeParameters = (n: Node, at: Locals) => {
      const where = kids(n).find((c) => c.type === 'where_clause');
      for (const p of kids(field(n, 'type_parameters'))) {
        const name = field(p, 'name')?.text;
        if (!name || p.type === 'lifetime_parameter') continue;
        // `T: Store` is used as a `Store`.
        const bound = kids(field(p, 'bounds'))[0] ?? kids(kids(where ?? null).find((w) => field(w, 'left')?.text === name)?.childForFieldName('bounds') ?? null)[0];
        const type = bound ? typeOf(bound, self) : null;
        at.bind(name, type && !(type.path.length === 1 && type.path[0] === name) ? { path: type.path, parameter: true } : { parameter: true });
      }
    };
    /** Inside a macro there are only tokens: paths, and names followed by brackets. */
    const tokens = (n: Node, at: Locals): void => {
      const list = n.children.filter((c): c is Node => !!c);
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c.type === 'token_tree') { tokens(c, at); continue; }
        if (!PATHS.has(c.type) || list[i - 1]?.type === '.') continue;
        const path = [c.text];
        while (list[i + 1]?.type === '::' && list[i + 2] && PATHS.has(list[i + 2].type)) { path.push(list[i + 2].text); i += 2; }
        const next = list[i + 1];
        const calls = next?.type === 'token_tree' && next.text[0] === '(' ? 'calls' : 'uses';
        if (path.length === 1 && next?.type === '.' && list[i + 2]?.type === 'identifier') {
          const on = c.text === 'self' ? self : at.get(c.text)?.type;
          if (on) refer(c, on.path, list[i + 3]?.type === 'token_tree' ? 'calls' : 'uses', new Locals(at), { member: list[i + 2].text });
        }
        if (c.type !== 'self' || path.length > 1) refer(c, path, calls, at);
      }
    };
    const visit = (n: Node, at: Locals, kind: RefKind = 'uses'): void => {
      const each = (nodes: (Node | null)[], s = at) => { for (const c of nodes) if (c) visit(c, s); };
      switch (n.type) {
        case 'line_comment': case 'block_comment': case 'lifetime': return;
        case 'use_declaration': {
          const out = kids(n).some((c) => c.type === 'visibility_modifier');
          for (const { path, as, at: where } of useLeaves(field(n, 'argument'))) {
            const { item: it } = split(m.depth && path[0] === 'super' ? path.slice(1) : path);
            if (as !== '*' && it.length) push(where, { name: it.at(-1)!, kind: out ? 're-exports' : 'imports', ...(it.length > 1 ? { from: bindingOf(mods.has(it[0]) ? ['self', ...it] : it) } : {}) });
          }
          return;
        }
        case 'mod_item': return;
        case 'identifier': case 'scoped_identifier':
          refer(n, pathOf(n), kind, at);
          if (n.type === 'scoped_identifier' && field(n, 'path')?.type === 'generic_type') each([field(field(n, 'path'), 'type_arguments')]);
          if (!pathOf(n)) each(kids(n));
          return;
        case 'type_identifier': case 'scoped_type_identifier':
          refer(n, pathOf(n), kind === 'uses' ? 'uses-type' : kind, at);
          return;
        case 'generic_type': { const t = field(n, 'type'); if (t) visit(t, at, kind); each([field(n, 'type_arguments')]); return; }
        case 'generic_function': { const f = field(n, 'function'); if (f) visit(f, at, kind); each([field(n, 'type_arguments')]); return; }
        case 'call_expression': { const f = field(n, 'function'); if (f) visit(f, at, 'calls'); each([field(n, 'arguments')]); return; }
        case 'field_expression': {
          const on = field(n, 'value');
          const name = field(n, 'field');
          const t = typeOfExpr(on, at);
          if (name && t?.path.length) {
            // A field is part of its type; a method is itself or nothing.
            if (kind === 'calls') refer(name, t.path, kind, new Locals(at), { member: name.text });
            else refer(name, [...t.path, name.text], kind, at);
          }
          each([on]);
          return;
        }
        case 'macro_invocation': {
          refer(n, pathOf(field(n, 'macro')), 'calls', at);
          for (const c of kids(n)) if (c.type === 'token_tree') tokens(c, at);
          return;
        }
        case 'token_tree': tokens(n, at); return;
        case 'macro_definition': for (const r of kids(n)) { const right = field(r, 'right'); if (right) tokens(right, at); } return;
        case 'attribute_item': case 'inner_attribute_item': for (const t of n.descendantsOfType('token_tree')) if (t && t.parent?.type === 'attribute') tokens(t, at); return;
        case 'let_declaration': {
          const type = field(n, 'type');
          const value = field(n, 'value');
          each([type, value, field(n, 'alternative')]);
          bindPattern(field(n, 'pattern'), at, type ? typeOf(type, self) : typeOfExpr(value, at));
          return;
        }
        case 'let_condition': { const v = field(n, 'value'); each([v]); bindPattern(field(n, 'pattern'), at, typeOfExpr(v, at)); return; }
        case 'for_expression': {
          const own = new Locals(at);
          each([field(n, 'value')]);
          bindPattern(field(n, 'pattern'), own);
          each([field(n, 'body')], own);
          return;
        }
        case 'match_expression': {
          const v = field(n, 'value');
          each([v]);
          const type = typeOfExpr(v, at);
          for (const arm of kids(field(n, 'body'))) {
            const own = new Locals(at);
            bindPattern(field(arm, 'pattern'), own, type);
            each([field(arm, 'value')], own);
          }
          return;
        }
        case 'closure_expression': {
          const own = new Locals(at);
          for (const p of kids(field(n, 'parameters'))) {
            if (p.type !== 'parameter') { bindPattern(p, own); continue; }
            each([field(p, 'type')]);
            bindPattern(field(p, 'pattern'), own, typeOf(field(p, 'type'), self));
          }
          each([field(n, 'return_type'), field(n, 'body')], own);
          return;
        }
        case 'struct_expression': {
          const t = field(n, 'name');
          if (t) visit(t, at);
          for (const f of kids(field(n, 'body'))) {
            if (f.type === 'field_initializer') each([field(f, 'value')]);
            else each(kids(f)); // the shorthand `Item { name }`, or `..rest`
          }
          return;
        }
        case 'function_item': case 'function_signature_item': case 'struct_item': case 'union_item': case 'enum_item': case 'type_item': case 'trait_item': case 'impl_item': {
          const own = new Locals(at);
          typeParameters(n, own);
          if (n.type === 'impl_item') {
            const trait = field(n, 'trait');
            const type = field(n, 'type');
            if (trait) visit(trait, own, 'extends');
            if (type) visit(type, own);
          }
          const skip = new Set([field(n, 'name')?.id, field(n, 'parameters')?.id, field(n, 'body')?.id, field(n, 'trait')?.id, n.type === 'impl_item' ? field(n, 'type')?.id : undefined]);
          for (const c of kids(n)) {
            if (skip.has(c.id)) continue;
            if (n.type === 'trait_item' && c.type === 'trait_bounds') for (const b of kids(c)) visit(b, own, 'extends');
            else visit(c, own);
          }
          for (const p of kids(field(n, 'parameters'))) {
            each([field(p, 'type')], own);
            if (p.type === 'parameter') bindPattern(field(p, 'pattern'), own, typeOf(field(p, 'type'), self));
          }
          each([field(n, 'body')], own);
          return;
        }
        case 'type_parameter': each([field(n, 'bounds'), field(n, 'default_type')]); return;
        case 'const_parameter': each([field(n, 'type')]); return;
        case 'enum_variant': case 'field_declaration': case 'const_item': case 'static_item': case 'associated_type':
          { const name = field(n, 'name')?.id; each(kids(n).filter((c) => c.id !== name)); }
          return;
      }
      const s = SCOPES.has(n.type) ? new Locals(at) : at;
      if (n.type === 'block') {
        // Items in a block are seen by all of it.
        for (const c of kids(n)) {
          if (c.type === 'use_declaration') for (const { path, as } of useLeaves(field(c, 'argument'))) { if (as !== '*') s.bind(as, { path }); }
          else if (/_item$/.test(c.type) && field(c, 'name')) s.bind(field(c, 'name')!.text);
        }
      }
      each(kids(n), s);
    };
    visit(item, m.names);
  }
  return info;
}

/** Modules by the files they are in, and the workspace's own crates by the name in their
 *  Cargo.toml. A module moved with `#[path]` is not found. */
function moduleResolver(ctx: ResolveContext): ModuleResolver {
  const ROOT = /(?:^|\/)(?:mod|lib|main)\.rs$/;
  const first = (...paths: string[]) => paths.map((p) => posix.normalize(p)).find((p) => ctx.has(p)) ?? null;
  const parent = (file: string): string | null => {
    if (/(?:^|\/)(?:lib|main)\.rs$/.test(file)) return null;
    const dir = /(?:^|\/)mod\.rs$/.test(file) ? posix.dirname(posix.dirname(file)) : posix.dirname(file);
    return dir === '.' ? null : first(`${dir}/mod.rs`, `${dir}/lib.rs`, `${dir}/main.rs`, `${dir}.rs`);
  };
  const rootOf = (file: string): string => {
    for (let f: string | null = file, i = 0; f && i < 50; i++) { file = f; f = parent(f); }
    return file;
  };
  const child = (file: string, name: string): string | null => {
    // A crate's root can have any name (`tests/it.rs`): its modules are beside it.
    const dir = ROOT.test(file) ? posix.dirname(file) : file.replace(/\.rs$/, '');
    return first(`${dir}/${name}.rs`, `${dir}/${name}/mod.rs`)
      ?? (ROOT.test(file) || parent(file) ? null : first(`${posix.dirname(file)}/${name}.rs`, `${posix.dirname(file)}/${name}/mod.rs`));
  };
  let crates: Map<string, string> | null = null;
  const crate = (name: string): string | null => {
    if (!crates) {
      crates = new Map();
      for (const f of ctx.files()) {
        if (posix.basename(f) !== 'Cargo.toml') continue;
        const text = ctx.read(f) ?? '';
        const section = (s: string) => new RegExp(`^\\[${s}\\]([^]*?)(?=^\\[|$(?![^]))`, 'm').exec(text)?.[1] ?? '';
        const value = (s: string, key: string) => new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, 'm').exec(s)?.[1];
        const lib = section('lib');
        const named = value(lib, 'name') ?? value(section('package'), 'name');
        const at = named && first(posix.join(posix.dirname(f), value(lib, 'path') ?? 'src/lib.rs'));
        if (at) crates.set(named.replaceAll('-', '_'), at);
      }
    }
    return crates.get(name) ?? null;
  };
  return {
    resolveModule(from, spec) {
      const [head, ...rest] = spec.split('::');
      let at: string | null = head === 'crate' ? rootOf(from) : head === 'self' ? from : head === 'super' ? parent(from) : child(from, head) ?? crate(head);
      for (const s of rest) {
        if (!at) return null;
        at = s === 'super' ? parent(at) : s === 'self' ? at : child(at, s);
      }
      return at;
    },
  };
}

export const rust: Language = {
  name: 'rust',
  ext: /\.rs$/,
  prepare: async () => { parser ??= await remoteParser(GRAMMAR); },
  analyze,
  moduleResolver,
  comment: /^\s*(?:\/\/|\/\*|\*\/|\*\s)/,
  testFile: /(?:^|\/|_)tests?\.rs$/,
};
