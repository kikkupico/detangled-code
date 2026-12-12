import ts from 'typescript';

import { posix } from 'node:path';
import type { Decl, DeclKind, FileInfo, Ref, RefKind } from '../symbols.js';
import type { Language, ModuleResolver, ResolveContext } from './index.js';

function scriptKind(path: string): ts.ScriptKind {
  if (/\.tsx$/.test(path)) return ts.ScriptKind.TSX;
  if (/\.jsx$/.test(path)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return !!(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === kind));
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  const out: string[] = [];
  for (const el of name.elements) if (!ts.isOmittedExpression(el)) out.push(...bindingNames(el.name));
  return out;
}

function memberName(m: ts.ClassElement): string | null {
  if (ts.isConstructorDeclaration(m)) return 'constructor';
  const n = m.name;
  if (!n) return null;
  if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n)) return n.text;
  return null;
}

function memberKind(m: ts.ClassElement): DeclKind {
  if (ts.isConstructorDeclaration(m)) return 'constructor';
  if (ts.isGetAccessor(m) || ts.isSetAccessor(m)) return 'accessor';
  if (ts.isPropertyDeclaration(m)) return 'property';
  return 'method';
}

/** Identifiers that name something rather than refer to something. */
function isNameOnly(id: ts.Identifier): boolean {
  const p = id.parent;
  if (!p) return true;
  if ((ts.isPropertyAccessExpression(p) || ts.isQualifiedName(p)) && (ts.isPropertyAccessExpression(p) ? p.name : p.right) === id) return true;
  if ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p)
    || ts.isMethodSignature(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isEnumMember(p)
    || ts.isJsxAttribute(p) || ts.isPropertyAccessExpression(p)) && (p as { name?: ts.Node }).name === id) return true;
  if ((ts.isBindingElement(p) || ts.isImportSpecifier(p) || ts.isExportSpecifier(p)) && p.propertyName === id) return true;
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return true;
  return false;
}

export function analyze(path: string, text: string, refs = true): FileInfo {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
  const line = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const info: FileInfo = {
    decls: [],
    topNames: new Set(),
    imports: new Map(),
    reexports: new Map(),
    starExports: [],
    refsByLine: new Map(),
  };

  const add = (name: string, kind: DeclKind, node: ts.Node, parent?: Decl): Decl => {
    const d: Decl = {
      name: parent ? `${parent.name}${kind === 'block' ? ' › ' : '.'}${name}` : name,
      top: parent ? parent.top : name,
      kind,
      start: line(node.getStart(sf, true)),
      end: line(node.getEnd()),
      parent,
    };
    info.decls.push(d);
    if (!parent) info.topNames.add(name);
    return d;
  };

  const defaultOf = (node: ts.Node, name: string | undefined) => {
    if (hasModifier(node, ts.SyntaxKind.DefaultKeyword)) info.defaultName = name ?? 'default';
  };

  /** Test-style blocks: describe('x', () => { it('y', ...) }) become nested declarations. */
  const block = (st: ts.Statement, parent?: Decl): void => {
    if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression)) return;
    const call = st.expression;
    const first = call.arguments[0];
    if (!first || !ts.isStringLiteralLike(first)) return;
    const callee = call.expression.getText(sf);
    if (callee.length > 24 || /\s/.test(callee)) return;
    const title = first.text.length > 50 ? `${first.text.slice(0, 49)}…` : first.text;
    const d = add(`${callee}(${JSON.stringify(title)})`, 'block', st, parent);
    const fn = call.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)) as ts.ArrowFunction | ts.FunctionExpression | undefined;
    if (fn && ts.isBlock(fn.body)) for (const inner of fn.body.statements) block(inner, d);
  };

  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st)) {
      block(st);
    } else if (ts.isFunctionDeclaration(st)) {
      add(st.name?.text ?? 'default', 'function', st);
      defaultOf(st, st.name?.text);
    } else if (ts.isClassDeclaration(st)) {
      const c = add(st.name?.text ?? 'default', 'class', st);
      defaultOf(st, st.name?.text);
      for (const m of st.members) {
        const mn = memberName(m);
        if (mn) add(mn, memberKind(m), m, c);
      }
    } else if (ts.isInterfaceDeclaration(st)) {
      add(st.name.text, 'interface', st);
      defaultOf(st, st.name.text);
    } else if (ts.isTypeAliasDeclaration(st)) {
      add(st.name.text, 'type', st);
    } else if (ts.isEnumDeclaration(st)) {
      add(st.name.text, 'enum', st);
    } else if (ts.isModuleDeclaration(st) && ts.isIdentifier(st.name)) {
      add(st.name.text, 'namespace', st);
    } else if (ts.isVariableStatement(st)) {
      const ds = st.declarationList.declarations;
      for (const d of ds) {
        const fn = d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer));
        for (const n of bindingNames(d.name)) add(n, fn ? 'function' : 'variable', ds.length === 1 ? st : d);
      }
    } else if (ts.isExportAssignment(st)) {
      if (ts.isIdentifier(st.expression)) info.defaultName = st.expression.text;
      else add('default', 'default', st);
    } else if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text;
      const c = st.importClause;
      if (c?.name) info.imports.set(c.name.text, { spec, imported: 'default' });
      const nb = c?.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) info.imports.set(nb.name.text, { spec, imported: '*' });
      else if (nb) for (const el of nb.elements) info.imports.set(el.name.text, { spec, imported: (el.propertyName ?? el.name).text });
    } else if (ts.isImportEqualsDeclaration(st) && ts.isExternalModuleReference(st.moduleReference)
      && ts.isStringLiteral(st.moduleReference.expression)) {
      info.imports.set(st.name.text, { spec: st.moduleReference.expression.text, imported: '*' });
    } else if (ts.isExportDeclaration(st)) {
      const spec = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : null;
      const ec = st.exportClause;
      if (!ec && spec) info.starExports.push(spec);
      else if (ec && ts.isNamespaceExport(ec) && spec) info.reexports.set(ec.name.text, { spec, imported: '*' });
      else if (ec && ts.isNamedExports(ec)) {
        for (const el of ec.elements) {
          const from = (el.propertyName ?? el.name).text;
          info.reexports.set(el.name.text, spec ? { spec, imported: from } : { local: from });
        }
      }
    }
  }

  if (!refs) return info;

  const push = (ln: number, r: Ref) => {
    const list = info.refsByLine.get(ln);
    if (list) list.push(r);
    else info.refsByLine.set(ln, [r]);
  };
  /** The kind of a reference, from the expression `n` that makes it (a name, or `a.b`). */
  const kindOf = (n: ts.Node): RefKind => {
    let p = n.parent;
    // Climb out of `a.b.c` and `A.B` to the position the whole thing stands in.
    while (p && (ts.isPropertyAccessExpression(p) || ts.isQualifiedName(p)) && (p as ts.PropertyAccessExpression | ts.QualifiedName).getStart(sf) === n.getStart(sf)) { n = p; p = p.parent; }
    if (!p) return 'uses';
    if ((ts.isCallExpression(p) || ts.isNewExpression(p) || ts.isDecorator(p)) && p.expression === n) return 'calls';
    if (ts.isTaggedTemplateExpression(p) && p.tag === n) return 'calls';
    if ((ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p)) && p.tagName === n) return 'calls';
    if (ts.isExpressionWithTypeArguments(p) && ts.isHeritageClause(p.parent)) return 'extends';
    for (let a: ts.Node | undefined = n.parent; a && !ts.isSourceFile(a); a = a.parent) {
      if (ts.isImportDeclaration(a) || ts.isImportEqualsDeclaration(a)) return 'imports';
      if (ts.isExportDeclaration(a)) return 're-exports';
      if (ts.isTypeNode(a) && !ts.isExpressionWithTypeArguments(a)) return 'uses-type';
      if (ts.isStatement(a) || ts.isClassElement(a) || ts.isExpression(a) && !ts.isPropertyAccessExpression(a)) break;
    }
    return 'uses';
  };
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) {
      if (!isNameOnly(n)) push(line(n.getStart(sf)), { name: n.text, kind: kindOf(n) });
    } else if (ts.isPropertyAccessExpression(n) && n.expression.kind === ts.SyntaxKind.ThisKeyword) {
      let c: ts.Node | undefined = n.parent;
      while (c && !ts.isClassDeclaration(c)) c = c.parent;
      if (c && ts.isClassDeclaration(c)) push(line(n.name.getStart(sf)), { name: c.name?.text ?? 'default', member: n.name.text, self: true, kind: kindOf(n) });
    } else if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && ts.isIdentifier(n.name)) {
      push(line(n.name.getStart(sf)), { name: n.expression.text, member: n.name.text, kind: kindOf(n) });
    } else if (ts.isQualifiedName(n) && ts.isIdentifier(n.left)) {
      push(line(n.right.getStart(sf)), { name: n.left.text, member: n.right.text, kind: kindOf(n) });
    } else if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      // <Foo /> is an identifier tag name and is visited below; <foo.Bar /> is a property access.
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return info;
}


interface PathAlias {
  prefix: string;
  suffix: string;
  wildcard: boolean;
  targets: string[];
}

const EXTS = ['.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/** Relative imports and the root tsconfig's `paths` and `baseUrl`; packages are not followed. */
function moduleResolver(ctx: ResolveContext): ModuleResolver {
  const aliases: PathAlias[] = [];
  let baseUrl: string | null = null;
  const text = ctx.read('tsconfig.json');
  if (text) {
    const { config } = ts.parseConfigFileTextToJson('tsconfig.json', text);
    const co = config?.compilerOptions ?? {};
    if (typeof co.baseUrl === 'string') baseUrl = posix.normalize(co.baseUrl);
    const root = baseUrl ?? '.';
    for (const [key, targets] of Object.entries((co.paths ?? {}) as Record<string, string[]>)) {
      const star = key.indexOf('*');
      aliases.push({
        prefix: star < 0 ? key : key.slice(0, star),
        suffix: star < 0 ? '' : key.slice(star + 1),
        wildcard: star >= 0,
        targets: targets.map((t) => posix.join(root, t)),
      });
    }
  }

  const probe = (base: string): string | null => {
    base = posix.normalize(base);
    const candidates = [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => `${base}/index${e}`)];
    // ESM style: './a.js' written for './a.ts'
    const m = /\.(m|c)?jsx?$/.exec(base);
    if (m) {
      const stem = base.slice(0, -m[0].length);
      candidates.push(...['.ts', '.tsx', '.mts', '.cts', '.d.ts'].map((e) => stem + e));
    }
    return candidates.find((c) => ctx.has(c)) ?? null;
  };

  return {
    resolveModule(from, spec) {
      if (spec.startsWith('.')) return probe(posix.join(posix.dirname(from), spec));
      for (const a of aliases) {
        if (a.wildcard ? spec.startsWith(a.prefix) && spec.endsWith(a.suffix) : spec === a.prefix) {
          const mid = a.wildcard ? spec.slice(a.prefix.length, spec.length - a.suffix.length) : '';
          for (const t of a.targets) {
            const hit = probe(t.replace('*', mid));
            if (hit) return hit;
          }
        }
      }
      if (baseUrl) return probe(posix.join(baseUrl, spec));
      return null;
    },
  };
}

export const typescript: Language = {
  name: 'typescript',
  ext: /\.(?:[cm]?[jt]sx?)$/,
  analyze,
  moduleResolver,
  comment: /^\s*(?:\/\/|\/\*|\*)/,
  testFile: /[._-](?:test|spec)\.[cm]?[jt]sx?$/,
  typeFile: /\.d\.[cm]?ts$/,
};
