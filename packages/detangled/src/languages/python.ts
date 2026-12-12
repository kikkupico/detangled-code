import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { Language as Grammar, Parser, type Node } from 'web-tree-sitter';
import type { Binding, Decl, DeclKind, FileInfo, Ref, RefKind } from '../symbols.js';
import { ANY, lookUp, Scope } from './scope.js';
import type { Language, ModuleResolver, ResolveContext } from './index.js';

// The grammar ships in the package (grammars/), so installing detangled builds nothing.
// This file runs as dist/src/languages/python.js.
await Parser.init();
const grammar = await Grammar.load(readFileSync(new URL('../../../grammars/tree-sitter-python.wasm', import.meta.url)));
const parser = new Parser();
parser.setLanguage(grammar);

const ACCESSOR_DECORATORS = /^(?:property|(?:functools\.)?cached_property|\w+\.(?:setter|getter|deleter))$/;
const TYPE_FACTORIES = /^(?:typing\.)?(?:TypeVar|NewType|ParamSpec|TypeVarTuple)$/;
/** Clauses of an `if` or `try` whose blocks hold more top-level statements. */
const CLAUSES = new Set(['elif_clause', 'else_clause', 'except_clause', 'except_group_clause', 'finally_clause']);

const startLine = (n: Node) => n.startPosition.row + 1;
/** Last line a node is on: a node ending at column 0 stops at the line before. */
const endLine = (n: Node) => (n.endPosition.column === 0 && n.endPosition.row > n.startPosition.row ? n.endPosition.row : n.endPosition.row + 1);

/** The names an assignment target binds: `a`, `a, b`, `(a, [b, c])`; not `a.b` or `a[0]`. */
function targetNames(n: Node): string[] {
  if (n.type === 'identifier') return [n.text];
  if (['pattern_list', 'tuple_pattern', 'list_pattern', 'tuple', 'list', 'list_splat_pattern'].includes(n.type)) {
    return n.namedChildren.flatMap((c) => (c ? targetNames(c) : []));
  }
  return [];
}

function* blocksOf(n: Node): Generator<Node> {
  for (const c of n.namedChildren) {
    if (!c) continue;
    if (c.type === 'block') yield c;
    else if (CLAUSES.has(c.type)) yield* blocksOf(c);
  }
}

/** Identifiers that name something rather than refer to something. */
function isNameOnly(id: Node): boolean {
  const p = id.parent;
  if (!p) return true;
  const is = (field: string) => p.childForFieldName(field)?.id === id.id;
  if (p.type === 'attribute' && is('attribute')) return true;
  if (p.type === 'keyword_argument' && is('name')) return true;
  if ((p.type === 'function_definition' || p.type === 'class_definition') && is('name')) return true;
  if (p.type === 'parameters' || p.type === 'lambda_parameters') return true;
  if ((p.type === 'typed_parameter' || p.type === 'list_splat_pattern' || p.type === 'dictionary_splat_pattern') && p.parent?.type !== 'type'
    && p.namedChildren[0]?.id === id.id) return true;
  if ((p.type === 'default_parameter' || p.type === 'typed_default_parameter') && is('name')) return true;
  if (p.type === 'global_statement' || p.type === 'nonlocal_statement') return true;
  return false;
}

/** The names an import statement binds, and where each comes from. */
function importedNames(st: Node): { local: string; from: Binding }[] {
  const out: { local: string; from: Binding }[] = [];
  const spec = st.type === 'import_from_statement' ? st.childForFieldName('module_name')?.text : null;
  for (const n of st.childrenForFieldName('name')) {
    const alias = n.type === 'aliased_import' ? n.childForFieldName('alias')?.text : undefined;
    const name = (n.type === 'aliased_import' ? n.childForFieldName('name') : n)?.text;
    if (!name) continue;
    if (st.type === 'import_from_statement') {
      if (spec) out.push({ local: alias ?? name, from: { spec, imported: name } });
    } else {
      // `import a.b` binds `a`, the top package.
      const mod = alias ? name : name.split('.')[0];
      out.push({ local: alias ?? mod, from: { spec: mod, imported: '*' } });
    }
  }
  return out;
}

const COMPREHENSIONS = new Set(['list_comprehension', 'set_comprehension', 'dictionary_comprehension', 'generator_expression']);

/** What an `as` in a `with`, an `except` or a `case` binds. */
const aliasNames = (n: Node): string[] =>
  n.namedChildren.flatMap((c) => (c?.type === 'as_pattern_target' ? c.namedChildren.flatMap((t) => (t ? targetNames(t) : [])) : []));

/**
 * Binds every name a function's body assigns, however deep: in Python a name assigned
 * anywhere in a function is local to all of it, unless it is declared `global` or
 * `nonlocal`. Functions, classes and comprehensions inside keep their own names to
 * themselves, save that `:=` in a comprehension binds outside it.
 */
function bindBody(scope: Scope, body: Node): void {
  const elsewhere = new Set<string>();
  const found: { name: string; from?: Binding }[] = [];
  const names = (list: string[]) => { for (const name of list) found.push({ name }); };
  const walk = (n: Node): void => {
    switch (n.type) {
      case 'function_definition': case 'class_definition':
        names([n.childForFieldName('name')?.text ?? '']);
        return;
      case 'lambda': return;
      case 'import_statement': case 'import_from_statement':
        for (const i of importedNames(n)) found.push({ name: i.local, from: i.from });
        return;
      case 'global_statement': case 'nonlocal_statement':
        for (const c of n.namedChildren) if (c) elsewhere.add(c.text);
        return;
      case 'assignment': case 'augmented_assignment': case 'for_statement': {
        const left = n.childForFieldName('left');
        if (left) names(targetNames(left));
        break;
      }
      case 'named_expression': names([n.childForFieldName('name')?.text ?? '']); break;
      case 'as_pattern': names(aliasNames(n)); break;
      case 'case_pattern': {
        // `case name:` captures; `case a.b:` and `case Cls():` refer.
        const only = n.namedChildren.length === 1 ? n.namedChildren[0] : null;
        if (only?.type === 'dotted_name' && only.namedChildren.length === 1) names([only.text]);
        break;
      }
    }
    for (const c of n.namedChildren) if (c) walk(c);
  };
  walk(body);
  for (const f of found) if (f.name && !elsewhere.has(f.name)) scope.bind(f.name, ANY, f.from);
}

function parameterNames(params: Node | null): string[] {
  return (params?.namedChildren ?? []).flatMap((p): string[] => {
    if (!p) return [];
    if (p.type === 'default_parameter' || p.type === 'typed_default_parameter') return [p.childForFieldName('name')?.text ?? ''];
    if (p.type === 'typed_parameter' || p.type === 'dictionary_splat_pattern' || p.type === 'list_splat_pattern') {
      const inner = p.namedChildren[0];
      return inner ? (inner.type === 'identifier' ? [inner.text] : parameterNames(p)) : [];
    }
    return targetNames(p);
  });
}

const typeParameterNames = (n: Node): string[] =>
  (n.childForFieldName('type_parameters')?.namedChildren ?? []).flatMap((t) => t?.descendantsOfType('identifier').slice(0, 1).map((i) => i!.text) ?? []);

export function analyze(path: string, text: string, refs = true): FileInfo {
  const tree = parser.parse(text);
  if (!tree) throw new Error(`could not parse ${path}`);
  try {
    return read(tree.rootNode, refs);
  } finally {
    tree.delete();
  }
}

function read(root: Node, refs: boolean): FileInfo {
  const info: FileInfo = {
    decls: [],
    topNames: new Set(),
    imports: new Map(),
    reexports: new Map(),
    starExports: [],
    refsByLine: new Map(),
  };

  /** `node` is what the range covers: a decorated definition starts at its first decorator. */
  const add = (name: string, kind: DeclKind, node: Node, parent?: Decl): Decl => {
    const d: Decl = {
      name: parent ? `${parent.name}.${name}` : name,
      top: parent ? parent.top : name,
      kind,
      start: startLine(node),
      end: endLine(node),
      parent,
    };
    info.decls.push(d);
    if (!parent) info.topNames.add(name);
    return d;
  };

  const member = (st: Node, cls: Decl): void => {
    const def = st.type === 'decorated_definition' ? st.childForFieldName('definition') : st;
    if (!def) return;
    const name = def.childForFieldName('name')?.text;
    if (def.type === 'function_definition' && name) {
      const decorators = st.type === 'decorated_definition'
        ? st.namedChildren.filter((c) => c?.type === 'decorator').map((c) => c!.text.slice(1).trim().replace(/\(.*$/s, ''))
        : [];
      const kind: DeclKind = name === '__init__' ? 'constructor' : decorators.some((d) => ACCESSOR_DECORATORS.test(d)) ? 'accessor' : 'method';
      add(name, kind, st, cls);
    } else if (def.type === 'class_definition' && name) {
      add(name, 'class', st, cls);
    } else if (st.type === 'expression_statement') {
      const a = st.namedChildren[0];
      if (a?.type !== 'assignment') return;
      const left = a.childForFieldName('left');
      for (const n of left ? targetNames(left) : []) add(n, 'property', st, cls);
    }
  };

  const assignment = (st: Node, a: Node): void => {
    // `a = b = 1` binds both; the right side of the outer assignment is the inner one.
    const lefts: Node[] = [];
    let cur: Node | null = a;
    let last: Node = a;
    while (cur?.type === 'assignment') {
      const l = cur.childForFieldName('left');
      if (l) lefts.push(l);
      last = cur;
      cur = cur.childForFieldName('right');
    }
    const type = last.childForFieldName('type')?.text.trim();
    const right = last.childForFieldName('right');
    const kind: DeclKind = type && /(?:^|\.)TypeAlias$/.test(type) ? 'type'
      : right?.type === 'lambda' ? 'function'
      : right?.type === 'call' && TYPE_FACTORIES.test(right.childForFieldName('function')?.text ?? '') ? 'type'
      : 'variable';
    for (const l of lefts) for (const n of targetNames(l)) add(n, kind, st);
  };

  const statement = (st: Node): void => {
    const def = st.type === 'decorated_definition' ? st.childForFieldName('definition') : st;
    if (!def) return;
    if (def.type === 'function_definition') {
      const name = def.childForFieldName('name')?.text;
      if (name) add(name, 'function', st);
    } else if (def.type === 'class_definition') {
      const name = def.childForFieldName('name')?.text;
      if (!name) return;
      const c = add(name, 'class', st);
      for (const m of def.childForFieldName('body')?.namedChildren ?? []) if (m) member(m, c);
    } else if (st.type === 'expression_statement') {
      const a = st.namedChildren[0];
      if (a?.type === 'assignment') assignment(st, a);
    } else if (st.type === 'type_alias_statement') {
      const left = st.childForFieldName('left');
      const id = left && (left.descendantsOfType('identifier')[0] ?? null);
      if (id) add(id.text, 'type', st);
    } else if (st.type === 'import_statement' || st.type === 'import_from_statement') {
      const spec = st.childForFieldName('module_name')?.text;
      if (spec && st.namedChildren.some((c) => c?.type === 'wildcard_import')) info.starExports.push(spec);
      for (const { local, from } of importedNames(st)) {
        info.imports.set(local, from);
        // Whatever a module imports, others can import from it: `__init__.py` re-exports this way.
        if (spec) info.reexports.set(local, from);
      }
    } else if (st.type === 'if_statement' || st.type === 'try_statement') {
      // `if TYPE_CHECKING:` imports, `try: import x / except ImportError:` fallbacks.
      for (const b of blocksOf(st)) for (const inner of b.namedChildren) if (inner) statement(inner);
    }
  };

  for (const st of root.namedChildren) if (st) statement(st);

  if (!refs) return info;

  const push = (ln: number, r: Ref) => {
    const list = info.refsByLine.get(ln);
    if (list) list.push(r);
    else info.refsByLine.set(ln, [r]);
  };
  /** The kind of a reference, from the expression `n` that makes it (a name, or `a.b`). */
  const kindOf = (n: Node): RefKind => {
    let p = n.parent;
    // Climb out of `a.b.c` to the position the whole thing stands in.
    while (p && p.type === 'attribute' && p.childForFieldName('object')?.id === n.id) { n = p; p = p.parent; }
    if (!p) return 'uses';
    if (p.type === 'call' && p.childForFieldName('function')?.id === n.id) return 'calls';
    if (p.type === 'decorator') return 'calls';
    if (p.type === 'argument_list' && p.parent?.type === 'class_definition') return 'extends';
    for (let a: Node | null = n.parent; a && a.type !== 'module'; a = a.parent) {
      if (a.type === 'type') return 'uses-type';
      if (a.type === 'block' || a.type.endsWith('_statement') || a.type.endsWith('_definition')) break;
    }
    return 'uses';
  };
  const enclosingClass = (n: Node): string | null => {
    for (let a = n.parent; a; a = a.parent) if (a.type === 'class_definition') return a.childForFieldName('name')?.text ?? null;
    return null;
  };
  /** A reference to `name`, unless a function around it has a name of its own like that. */
  const refer = (ln: number, scope: Scope | null, name: string, kind: RefKind, member?: string) => {
    const bound = lookUp(scope, name);
    if (bound && !bound.from) return;
    push(ln, { name, kind, ...(member === undefined ? {} : { member }), ...(bound?.from ? { from: bound.from } : {}) });
  };
  /** `scope` is what a name is looked up in; `outer` what a function written here sees. They
   *  differ inside a class, whose own names its methods don't see. */
  const visit = (n: Node, scope: Scope | null, outer: Scope | null): void => {
    const each = (nodes: (Node | null)[], s = scope, o = outer) => { for (const c of nodes) if (c) visit(c, s, o); };
    if (n.type === 'future_import_statement') return;
    if (n.type === 'import_statement' || n.type === 'import_from_statement') {
      // The names it binds, used by the import itself; the module path names nothing here.
      for (const b of n.childrenForFieldName('name')) {
        const local = b.type === 'aliased_import' ? b.childForFieldName('alias') : b;
        if (local) refer(startLine(local), scope, local.text.split('.')[0], 'imports');
      }
      return;
    }
    if (n.type === 'function_definition' || n.type === 'lambda') {
      const body = n.childForFieldName('body');
      const types = new Scope(outer);
      for (const t of typeParameterNames(n)) types.bind(t);
      const inner = new Scope(types);
      for (const p of parameterNames(n.childForFieldName('parameters'))) if (p) inner.bind(p);
      if (body && n.type === 'function_definition') bindBody(inner, body);
      // Defaults and annotations are read outside the function; only its body is inside.
      for (const c of n.namedChildren) {
        if (!c) continue;
        if (c.id === body?.id) visit(c, inner, inner);
        else visit(c, types.empty ? scope : types, outer);
      }
      return;
    }
    if (n.type === 'class_definition') {
      const body = n.childForFieldName('body');
      const types = new Scope(outer);
      for (const t of typeParameterNames(n)) types.bind(t);
      each(n.namedChildren.filter((c) => c?.id !== body?.id), types.empty ? scope : types);
      // A class body runs top to bottom: until it binds a name, the name is the one outside.
      const own = new Scope(types.empty ? outer : types);
      for (const st of body?.namedChildren ?? []) {
        if (!st) continue;
        visit(st, own, types.empty ? outer : types);
        bindBody(own, st);
      }
      return;
    }
    if (COMPREHENSIONS.has(n.type)) {
      const inner = new Scope(scope);
      const seen = new Scope(outer); // the same names, for a lambda written in it
      for (const c of n.namedChildren) if (c?.type === 'for_in_clause') for (const t of targetNames(c.childForFieldName('left')!)) { inner.bind(t); seen.bind(t); }
      each(n.namedChildren, inner, seen);
      return;
    }
    if (n.type === 'identifier') {
      if (!isNameOnly(n)) refer(startLine(n), scope, n.text, kindOf(n));
    } else if (n.type === 'attribute') {
      const obj = n.childForFieldName('object');
      const attr = n.childForFieldName('attribute');
      if (obj?.type === 'identifier' && attr) {
        const cls = obj.text === 'self' || obj.text === 'cls' ? enclosingClass(n) : null;
        if (cls) {
          push(startLine(attr), { name: cls, member: attr.text, self: true, kind: kindOf(n) });
          return;
        }
        refer(startLine(attr), scope, obj.text, kindOf(n), attr.text);
      }
    }
    each(n.namedChildren);
  };
  visit(root, null, null);
  return info;
}

/**
 * Relative imports, and absolute ones from the root of the importing file's package (the
 * first directory up without an `__init__.py`), the repo root, or `src/`. Installed
 * packages and the standard library are not followed.
 */
function moduleResolver(ctx: ResolveContext): ModuleResolver {
  const probe = (base: string): string | null => {
    base = posix.normalize(base);
    const candidates = [`${base}.py`, `${base}.pyi`, posix.join(base, '__init__.py'), posix.join(base, '__init__.pyi')];
    return candidates.find((c) => ctx.has(c)) ?? null;
  };
  const isPackage = (dir: string) => ctx.has(posix.join(dir, '__init__.py')) || ctx.has(posix.join(dir, '__init__.pyi'));
  const roots = (from: string): string[] => {
    let d = posix.dirname(from);
    while (d !== '.' && isPackage(d)) d = posix.dirname(d);
    return [...new Set([d, '.', 'src'])];
  };
  const resolveModule = (from: string, spec: string): string | null => {
    const [, dots, rest] = /^(\.*)(.*)$/.exec(spec)!;
    const path = rest.split('.').join('/');
    if (dots.length) {
      let d = posix.dirname(from);
      for (let i = 1; i < dots.length; i++) d = posix.dirname(d);
      return probe(path ? posix.join(d, path) : d);
    }
    for (const root of roots(from)) {
      const hit = probe(posix.join(root, path));
      if (hit) return hit;
    }
    return null;
  };
  return {
    resolveModule,
    submodule: (from, spec, name) => resolveModule(from, spec.endsWith('.') ? spec + name : `${spec}.${name}`),
  };
}

export const python: Language = {
  name: 'python',
  ext: /\.pyi?$/,
  analyze,
  moduleResolver,
  comment: /^\s*#/,
  testFile: /(?:^|\/)(?:test_[^/]*|[^/]*_test|conftest)\.py$/,
  typeFile: /\.pyi$/,
};
