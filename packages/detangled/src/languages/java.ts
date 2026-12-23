// Java. A name is a type of this file, an imported one, or one of the same package, whose
// file is called after it. Members are looked for on the type a value is declared with, and
// then on what that type extends (`supers`), as the language does.
import type { Node } from 'web-tree-sitter';
import type { Decl, DeclKind, FileInfo, Ref, RefKind } from '../symbols.js';
import { bundledParser } from './grammar.js';
import type { Language } from './index.js';
import { byModuleName } from './modulename.js';

const parser = await bundledParser('java');

const startLine = (n: Node) => n.startPosition.row + 1;
const endLine = (n: Node) => n.endPosition.row + 1;
const isComment = (n: Node) => n.type === 'line_comment' || n.type === 'block_comment';
const kids = (n: Node | null | undefined): Node[] => (n?.namedChildren ?? []).filter((c): c is Node => !!c && !isComment(c));
const field = (n: Node | null | undefined, name: string): Node | null => n?.childForFieldName(name) ?? null;
const isType = (name: string) => /^[A-Z]/.test(name);

const TYPES: Record<string, DeclKind> = {
  class_declaration: 'class', interface_declaration: 'interface', enum_declaration: 'enum', record_declaration: 'type', annotation_type_declaration: 'interface',
};
const SCOPES = new Set(['block', 'constructor_body', 'for_statement', 'enhanced_for_statement', 'try_with_resources_statement', 'catch_clause', 'switch_rule', 'switch_block_statement_group', 'if_statement', 'while_statement', 'class_body']);

/** What a block binds: variables with the name of their type, where it is written, and
 *  type parameters and local classes and methods, which are nothing outside it. */
class Locals {
  private names = new Map<string, string | null>();
  constructor(readonly up: Locals | null) {}
  bind(name: string, type: string | null = null): void { this.names.set(name, type); }
  /** undefined when the name is not local */
  get(name: string): string | null | undefined {
    for (let s: Locals | null = this; s; s = s.up) if (s.names.has(name)) return s.names.get(name);
    return undefined;
  }
}

/** The dotted name of a type, without what it is generic over; null for `int` and `int[]`. */
function typeName(n: Node | null | undefined): string | null {
  if (!n) return null;
  if (n.type === 'generic_type' || n.type === 'annotated_type') return typeName(kids(n).find((c) => /identifier|generic/.test(c.type)));
  return n.type === 'type_identifier' || n.type === 'scoped_type_identifier' || n.type === 'identifier' ? n.text.replace(/\s|<[^]*>|@\w+/g, '') : null;
}

function analyze(path: string, text: string, refs = true): FileInfo {
  const tree = parser.parse(text);
  if (!tree) throw new Error(`could not parse ${path}`);
  try {
    return read(tree.rootNode, refs);
  } finally {
    tree.delete();
  }
}

function read(root: Node, refs: boolean): FileInfo {
  const supers = new Map<string, Pick<Ref, 'name' | 'member' | 'from'>[]>();
  const info: FileInfo = { decls: [], topNames: new Set(), imports: new Map(), reexports: new Map(), starExports: [], open: [], refsByLine: new Map(), supers };
  /** Short names of nested types, of this file and imported, and what they are nested in. */
  const nested = new Map<string, string>();
  const statics = new Map<string, string>();
  const staticOpen: string[] = [];
  /** `Type.member` -> the type it has here, for the types of this file */
  const has = new Map<string, string | null>();

  const importType = (path: string[]): string | null => {
    const t = path.findIndex(isType);
    if (t < 0) return null;
    if (!info.imports.has(path[t])) info.imports.set(path[t], { spec: path.slice(0, t + 1).join('.'), imported: path[t] });
    if (t < path.length - 1) nested.set(path.at(-1)!, path.slice(t).join('.'));
    return path.slice(t).join('.');
  };
  for (const st of kids(root)) {
    if (st.type === 'package_declaration') info.open!.unshift({ spec: kids(st).at(-1)!.text, as: '', qualified: false, hiding: [], types: true, package: true });
    if (st.type !== 'import_declaration') continue;
    const path = kids(st)[0].text.split('.');
    const star = kids(st).some((c) => c.type === 'asterisk');
    if (st.children.some((c) => c?.type === 'static')) {
      const type = importType(star ? path : path.slice(0, -1));
      if (type) { if (star) staticOpen.push(type); else statics.set(path.at(-1)!, type); }
    } else if (star) info.open!.push({ spec: path.join('.'), as: '', qualified: false, hiding: [], types: true, package: true });
    else importType(path);
  }

  const add = (name: string, kind: DeclKind, n: Node, parent?: Decl): Decl => {
    let start = startLine(n);
    for (let p = n.previousNamedSibling; p && isComment(p) && endLine(p) >= start - 1; p = p.previousNamedSibling) {
      if (p.previousNamedSibling && endLine(p.previousNamedSibling) === startLine(p)) break;
      start = startLine(p);
    }
    const full = parent ? `${parent.name}.${name}` : name;
    const d: Decl = { name: full, top: parent ? parent.top : name, kind, start, end: endLine(n), parent };
    info.decls.push(d);
    if (!parent) info.topNames.add(name);
    return d;
  };
  const declared = new Map<number, Decl>();
  const type = (n: Node, parent?: Decl): void => {
    const name = field(n, 'name')!.text;
    const d = add(name, TYPES[n.type], n, parent);
    declared.set(n.id, d);
    if (parent) nested.set(name, d.name);
    for (const p of n.type === 'record_declaration' ? kids(field(n, 'parameters')) : []) {
      const c = field(p, 'name')?.text;
      if (c) has.set(`${d.name}.${c}`, typeName(field(p, 'type')));
    }
    const body = kids(field(n, 'body')).flatMap((c) => (c.type === 'enum_body_declarations' ? kids(c) : [c]));
    for (const m of body) {
      if (TYPES[m.type]) type(m, d);
      else if (m.type === 'field_declaration' || m.type === 'constant_declaration') {
        for (const v of m.childrenForFieldName('declarator')) {
          const f = field(v, 'name')!.text;
          add(f, 'property', m, d);
          has.set(`${d.name}.${f}`, typeName(field(m, 'type')));
        }
      } else if (m.type === 'method_declaration' || m.type === 'annotation_type_element_declaration') {
        const f = field(m, 'name')!.text;
        add(f, 'method', m, d);
        has.set(`${d.name}.${f}`, typeName(field(m, 'type')));
      } else if (m.type === 'constructor_declaration' || m.type === 'compact_constructor_declaration') add('constructor', 'constructor', m, d);
      else if (m.type === 'enum_constant') has.set(`${d.name}.${field(m, 'name')!.text}`, d.name);
    }
  };
  const tops = kids(root).filter((c) => TYPES[c.type]);
  for (const t of tops) type(t);

  /** A type, or a member of one, as a reference from this file. */
  const refTo = (name: string, member?: string): Pick<Ref, 'name' | 'member' | 'from'> => {
    const path = name.split('.');
    if (!info.topNames.has(path[0]) && nested.has(path[0])) path.splice(0, 1, ...nested.get(path[0])!.split('.'));
    // Written out in full: `java.util.List`.
    const t = Math.max(0, path.findIndex(isType));
    const rest = [...path.slice(t + 1), ...(member ? [member] : [])].join('.');
    return { name: path[t], ...(rest ? { member: rest } : {}), ...(t ? { from: { spec: path.slice(0, t + 1).join('.'), imported: path[t] } } : {}) };
  };
  const parentsOf = (n: Node): Node[] => kids(n).filter((c) => /^(?:superclass|super_interfaces|extends_interfaces)$/.test(c.type)).flatMap((c) => kids(c).flatMap((x) => (x.type === 'type_list' ? kids(x) : [x])));
  for (const [id, d] of declared) {
    const n = root.descendantsOfType(Object.keys(TYPES)).find((c) => c?.id === id)!;
    supers.set(d.name, parentsOf(n).flatMap((p) => { const t = typeName(p); return t ? [refTo(t)] : []; }));
  }
  if (!refs) return info;

  const push = (n: Node, r: Ref) => {
    const list = info.refsByLine.get(startLine(n));
    if (list) list.push(r); else info.refsByLine.set(startLine(n), [r]);
  };
  const full = (t: string | null | undefined): string | null => (t ? (info.topNames.has(t.split('.')[0]) ? t : nested.get(t) ?? t) : null);
  const memberOf = (n: Node, on: string | null | undefined, member: string, kind: RefKind, up = false) => {
    if (on) push(n, { ...refTo(on, member), kind, exact: true, ...(up ? { inherited: true } : {}) });
  };

  /** `within` is the types around the code, the innermost first. */
  const code = (start: Node, at0: Locals, within0: string[]): void => {
    const visit = (n: Node, at: Locals, within: string[]): void => {
      const each = (nodes: (Node | null | undefined)[], s = at, w = within) => { for (const c of nodes) if (c) visit(c, s, w); };
      /** The enclosing type that has a member of this name; the innermost may inherit it. */
      const owner = (name: string): string | undefined => within.find((t) => has.has(`${t}.${name}`)) ?? within[0];
      const typeOf = (e: Node | null): string | null => {
        if (!e) return null;
        switch (e.type) {
          case 'this': return within[0] || null;
          case 'identifier': {
            const local = at.get(e.text);
            if (local !== undefined) return local;
            const t = within.find((w) => has.has(`${w}.${e.text}`));
            return t ? has.get(`${t}.${e.text}`)! : isType(e.text) ? e.text : null;
          }
          case 'parenthesized_expression': return typeOf(kids(e)[0] ?? null);
          case 'cast_expression': case 'object_creation_expression': return typeName(field(e, 'type'));
          case 'field_access': {
            const on = full(typeOf(field(e, 'object')));
            const name = field(e, 'field')!.text;
            return on ? has.get(`${on}.${name}`) ?? (isType(name) && !/^[A-Z\d_]+$/.test(name) ? `${on}.${name}` : null) : null;
          }
          case 'method_invocation': {
            const on = field(e, 'object') ? full(typeOf(field(e, 'object'))) : owner(field(e, 'name')!.text);
            return on ? has.get(`${on}.${field(e, 'name')!.text}`) ?? null : null;
          }
        }
        return null;
      };
      const useType = (t: Node, kind: RefKind) => {
        const name = typeName(t);
        if (name && name !== 'var' && at.get(name) === undefined) push(t, { ...refTo(name), kind });
      };
      /** What a member is taken from. In `Util.go()` that is a type, and only `go` is used. */
      const receiver = (on: Node) => {
        const type = (on.type === 'identifier' || on.type === 'type_identifier') && isType(on.text) && at.get(on.text) === undefined && !within.some((w) => has.has(`${w}.${on.text}`));
        if (on.type !== 'this' && !type) visit(on, at, within);
      };
      const typeParameters = (s: Locals) => {
        for (const p of kids(kids(n).find((c) => c.type === 'type_parameters'))) {
          const id = kids(p).find((c) => c.type === 'type_identifier' || c.type === 'identifier');
          if (id) s.bind(id.text);
        }
      };
      const bindParameters = (list: Node | null, s: Locals) => {
        for (const p of kids(list)) {
          const v = p.type === 'spread_parameter' ? kids(p).find((c) => c.type === 'variable_declarator') : p;
          const name = p.type === 'identifier' ? p : field(v, 'name');
          if (name) s.bind(name.text, p.type === 'formal_parameter' ? typeName(field(p, 'type')) : null);
        }
      };

      if (TYPES[n.type]) {
        const d = declared.get(n.id);
        const own = new Locals(at);
        const name = field(n, 'name')!;
        // A class inside a method is nothing outside it.
        if (!d) at.bind(name.text);
        typeParameters(own);
        for (const p of parentsOf(n)) { useSuper(p, own); }
        each(kids(n).filter((c) => c.id !== name.id && !/^(?:superclass|super_interfaces|extends_interfaces)$/.test(c.type)), own, [d ? d.name : '', ...within]);
        return;
      }
      switch (n.type) {
        case 'package_declaration': case 'type_parameter': {
          for (const b of kids(n).filter((c) => c.type === 'type_bound')) each(kids(b));
          return;
        }
        case 'import_declaration': {
          const path = kids(n)[0].text.split('.');
          const t = path.findIndex(isType);
          if (t >= 0) push(n, { name: path[t], ...(t < path.length - 1 ? { member: path.slice(t + 1).join('.') } : {}), from: { spec: path.slice(0, t + 1).join('.'), imported: path[t] }, kind: 'imports' });
          return;
        }
        case 'annotation': case 'marker_annotation': {
          const name = field(n, 'name')!;
          push(name, { ...refTo(name.text), kind: 'uses' });
          for (const a of kids(field(n, 'arguments'))) each(a.type === 'element_value_pair' ? [field(a, 'value')] : [a]);
          return;
        }
        case 'method_declaration': case 'constructor_declaration': case 'compact_constructor_declaration': {
          const own = new Locals(at);
          typeParameters(own);
          bindParameters(field(n, 'parameters'), own);
          const name = field(n, 'name')!;
          if (/@Override\b/.test(kids(n).find((c) => c.type === 'modifiers')?.text ?? '')) memberOf(name, within[0], name.text, 'extends', true);
          each(kids(n).filter((c) => c.id !== name.id), own);
          return;
        }
        case 'formal_parameter': case 'catch_formal_parameter': case 'spread_parameter': case 'record_pattern_component': case 'type_pattern':
          each(kids(n).filter((c) => c.type !== 'identifier' && c.type !== 'variable_declarator'));
          if (n.type === 'record_pattern_component' || n.type === 'type_pattern') {
            const id = kids(n).filter((c) => c.type === 'identifier').at(-1);
            if (id) at.bind(id.text, typeName(kids(n)[0]));
          }
          return;
        case 'record_pattern': { const t = kids(n)[0]; useType(t, 'uses-type'); each(kids(n).slice(1)); return; }
        case 'local_variable_declaration': {
          const t = field(n, 'type');
          each([kids(n).find((c) => c.type === 'modifiers'), t]);
          for (const v of n.childrenForFieldName('declarator')) {
            const value = field(v, 'value');
            each([value]);
            at.bind(field(v, 'name')!.text, t?.text === 'var' ? typeOf(value) : typeName(t));
          }
          return;
        }
        case 'field_declaration': case 'constant_declaration':
          each(kids(n).filter((c) => c.type !== 'variable_declarator'));
          each(n.childrenForFieldName('declarator').map((v) => field(v, 'value')));
          return;
        case 'enum_constant': each([field(n, 'arguments'), field(n, 'body')]); if (field(n, 'arguments')) memberOf(n, within[0], 'constructor', 'calls'); return;
        case 'enhanced_for_statement': case 'resource': case 'catch_clause': {
          const own = n.type === 'resource' ? at : new Locals(at);
          const t = field(n, 'type');
          const value = field(n, 'value');
          each([t, value]);
          if (n.type === 'catch_clause') {
            const p = kids(n).find((c) => c.type === 'catch_formal_parameter');
            const types = kids(kids(p).find((c) => c.type === 'catch_type'));
            each([p]);
            if (p) own.bind(field(p, 'name')!.text, types.length === 1 ? typeName(types[0]) : null);
          } else if (field(n, 'name')) own.bind(field(n, 'name')!.text, t?.text === 'var' ? typeOf(value) : typeName(t));
          if (n.type === 'resource' && !t) each(kids(n));
          each([field(n, 'body')], own);
          return;
        }
        case 'instanceof_expression': {
          const t = field(n, 'right');
          each([field(n, 'left'), t, field(n, 'pattern')]);
          if (field(n, 'name')) at.bind(field(n, 'name')!.text, typeName(t));
          return;
        }
        case 'lambda_expression': {
          const own = new Locals(at);
          const p = field(n, 'parameters');
          if (p?.type === 'identifier') own.bind(p.text); else { bindParameters(p, own); if (p?.type === 'formal_parameters') each([p]); }
          each([field(n, 'body')], own);
          return;
        }
        case 'object_creation_expression': {
          const t = field(n, 'type');
          const name = typeName(t);
          if (t && name && at.get(name) === undefined) push(t, { ...refTo(name, 'constructor'), kind: 'calls' });
          each(kids(t).filter((c) => c.type === 'type_arguments'));
          each([field(n, 'object'), field(n, 'arguments')]);
          const body = kids(n).find((c) => c.type === 'class_body');
          if (body) {
            const own = new Locals(at);
            for (const m of kids(body)) if (m.type === 'method_declaration') own.bind(`${field(m, 'name')!.text}()`);
            each(kids(body), own, ['', ...within]);
          }
          return;
        }
        case 'explicit_constructor_invocation': {
          const up = field(n, 'constructor')?.type === 'super';
          memberOf(n, within[0], 'constructor', 'calls', up);
          each([field(n, 'arguments')]);
          return;
        }
        case 'method_invocation': {
          const on = field(n, 'object');
          const name = field(n, 'name')!;
          if (!on) {
            if (at.get(`${name.text}()`) === undefined) {
              const from = within.find((t) => has.has(`${t}.${name.text}`)) ? undefined : statics.get(name.text);
              memberOf(name, from ?? owner(name.text) ?? null, name.text, 'calls');
              // Which of these it is, only their files say; the wrong ones find nothing.
              if (!from && !has.has(`${owner(name.text)}.${name.text}`)) for (const t of [...within.slice(1), ...staticOpen]) memberOf(name, t, name.text, 'calls');
            }
          } else if (on.type === 'super') memberOf(name, within[0], name.text, 'calls', true);
          else { memberOf(name, typeOf(on), name.text, 'calls'); receiver(on); }
          each([field(n, 'type_arguments'), field(n, 'arguments')]);
          return;
        }
        case 'field_access': {
          const on = field(n, 'object');
          const name = field(n, 'field')!;
          if (on?.type === 'super') memberOf(name, within[0], name.text, 'uses', true);
          else if (on) { memberOf(name, typeOf(on), name.text, 'uses'); receiver(on); }
          return;
        }
        case 'method_reference': {
          const [on, name] = kids(n);
          if (!on) return;
          const member = name ? name.text : 'constructor';
          memberOf(n, on.type === 'super' ? within[0] : on.type === 'type_identifier' ? on.text : typeOf(on), member, 'uses', on.type === 'super');
          if (on.type !== 'super') receiver(on);
          return;
        }
        case 'type_identifier': case 'scoped_type_identifier': useType(n, 'uses-type'); return;
        case 'generic_type': each(kids(n)); return;
        case 'identifier': {
          if (at.get(n.text) !== undefined) return;
          const t = within.find((w) => has.has(`${w}.${n.text}`));
          if (t) memberOf(n, t, n.text, 'uses');
          else if (statics.has(n.text)) memberOf(n, statics.get(n.text), n.text, 'uses');
          else if (isType(n.text) && !/^[A-Z\d_]{2,}$/.test(n.text)) push(n, { ...refTo(n.text), kind: 'uses' });
          else for (const w of [...within, ...staticOpen]) memberOf(n, w, n.text, 'uses');
          return;
        }
        case 'labeled_statement': each(kids(n).slice(1)); return;
        case 'break_statement': case 'continue_statement': return;
      }
      each(kids(n), SCOPES.has(n.type) ? new Locals(at) : at);
    };
    const useSuper = (p: Node, at: Locals) => {
      const name = typeName(p);
      if (name && at.get(name) === undefined) push(p, { ...refTo(name), kind: 'extends' });
      for (const c of kids(p)) if (c.type === 'type_arguments') visit(c, at, []);
    };
    visit(start, at0, within0);
  };
  const top = new Locals(null);
  for (const st of kids(root)) code(st, top, []);
  return info;
}

/** `core/src/main/java/com/x/Store.java` is `com.x.Store`: some end of the path is the name. */
const nameOf = (path: string): string | null => /^(.*)\.java$/.exec(path)?.[1].replaceAll('/', '.') ?? null;

export const java: Language = {
  name: 'java',
  ext: /\.java$/,
  nests: true,
  analyze,
  moduleResolver: (ctx) => {
    const by = byModuleName(ctx, nameOf);
    return { ...by, submodule: (from, spec, name) => by.resolveModule(from, `${spec}.${name}`) };
  },
  comment: /^\s*(?:\/\/|\/\*|\*\/|\*(?:\s|$))/,
  testFile: /(?:^|\/)(?:Test[A-Z]\w*|\w+(?:Tests?|TestCase|IT))\.java$/,
};
