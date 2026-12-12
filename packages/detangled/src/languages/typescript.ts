import ts from 'typescript';

import type { Decl, DeclKind, FileInfo, Ref, RefKind } from '../symbols.js';
import type { Language } from './index.js';
import { ANY, lookUp, Scope, TYPE, VALUE } from './scope.js';
import { moduleResolver } from './tsmodules.js';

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

function bindStatements(scope: Scope, statements: readonly ts.Statement[]): void {
  for (const st of statements) {
    if (ts.isFunctionDeclaration(st)) { if (st.name) scope.bind(st.name.text, VALUE); }
    else if (ts.isClassDeclaration(st) || ts.isEnumDeclaration(st) || ts.isImportEqualsDeclaration(st)) { if (st.name) scope.bind(st.name.text, ANY); }
    else if (ts.isModuleDeclaration(st)) { if (ts.isIdentifier(st.name)) scope.bind(st.name.text, ANY); }
    else if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) scope.bind(st.name.text, TYPE);
    else if (ts.isVariableStatement(st)) bindVariables(scope, st.declarationList);
  }
}

function bindVariables(scope: Scope, list: ts.VariableDeclarationList): void {
  for (const d of list.declarations) for (const n of bindingNames(d.name)) scope.bind(n, VALUE);
}

/** Every `var` of a function, which belongs to all of it however deep it is written. */
function bindVars(scope: Scope, n: ts.Node): void {
  if (ts.isFunctionLike(n) || ts.isClassLike(n)) return;
  if (ts.isVariableDeclarationList(n) && !(n.flags & ts.NodeFlags.BlockScoped)) bindVariables(scope, n);
  ts.forEachChild(n, (c) => bindVars(scope, c));
}

function bindInferred(scope: Scope, n: ts.Node): void {
  if (ts.isInferTypeNode(n)) scope.bind(n.typeParameter.name.text, TYPE);
  ts.forEachChild(n, (c) => bindInferred(scope, c));
}

/** The scope inside a node: a new one when it binds names of its own, else the one it is in.
 *  The file's own top level is not one, since its names are the declarations themselves. */
function scopeIn(n: ts.Node, up: Scope | null): Scope | null {
  const s = new Scope(up);
  if (ts.isFunctionLike(n) || ts.isClassLike(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) {
    for (const t of n.typeParameters ?? []) s.bind(t.name.text, TYPE);
  }
  if (ts.isFunctionLike(n)) {
    for (const p of n.parameters) for (const name of bindingNames(p.name)) s.bind(name, VALUE);
    if (ts.isFunctionExpression(n) && n.name) s.bind(n.name.text, VALUE);
    const body = (n as ts.FunctionLikeDeclaration).body;
    if (body) bindVars(s, body);
  } else if (ts.isClassExpression(n)) {
    if (n.name) s.bind(n.name.text, ANY);
  } else if (ts.isBlock(n) || ts.isModuleBlock(n)) {
    bindStatements(s, n.statements);
  } else if (ts.isCaseBlock(n)) {
    for (const c of n.clauses) bindStatements(s, c.statements);
  } else if (ts.isForStatement(n) || ts.isForInStatement(n) || ts.isForOfStatement(n)) {
    if (n.initializer && ts.isVariableDeclarationList(n.initializer)) bindVariables(s, n.initializer);
  } else if (ts.isCatchClause(n)) {
    for (const name of n.variableDeclaration ? bindingNames(n.variableDeclaration.name) : []) s.bind(name, VALUE);
  } else if (ts.isMappedTypeNode(n)) {
    s.bind(n.typeParameter.name.text, TYPE);
  } else if (ts.isConditionalTypeNode(n)) {
    bindInferred(s, n.extendsType);
  }
  return s.empty ? up : s;
}

/** Whether a name is written where a type goes or where a value does: `User` can be both at
 *  once, and a local of one kind does not hide the other. */
function spaceOf(id: ts.Identifier): number {
  const p = id.parent;
  if (ts.isQualifiedName(p)) return ANY;
  if (ts.isTypeReferenceNode(p) || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isTypeParameterDeclaration(p)) return TYPE;
  if (ts.isExpressionWithTypeArguments(p) && ts.isHeritageClause(p.parent)) {
    return p.parent.token === ts.SyntaxKind.ImplementsKeyword || ts.isInterfaceDeclaration(p.parent.parent) ? TYPE : VALUE;
  }
  return VALUE;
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
  const local = (id: ts.Identifier, scope: Scope | null) => scope !== null && lookUp(scope, id.text, spaceOf(id)) !== null;
  const visit = (n: ts.Node, outer: Scope | null): void => {
    const scope = scopeIn(n, outer);
    if (ts.isIdentifier(n)) {
      if (!isNameOnly(n) && !local(n, scope)) push(line(n.getStart(sf)), { name: n.text, kind: kindOf(n) });
    } else if (ts.isPropertyAccessExpression(n) && n.expression.kind === ts.SyntaxKind.ThisKeyword) {
      let c: ts.Node | undefined = n.parent;
      while (c && !ts.isClassDeclaration(c)) c = c.parent;
      if (c && ts.isClassDeclaration(c)) push(line(n.name.getStart(sf)), { name: c.name?.text ?? 'default', member: n.name.text, self: true, kind: kindOf(n) });
    } else if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && ts.isIdentifier(n.name)) {
      if (!local(n.expression, scope)) push(line(n.name.getStart(sf)), { name: n.expression.text, member: n.name.text, kind: kindOf(n) });
    } else if (ts.isQualifiedName(n) && ts.isIdentifier(n.left)) {
      if (!local(n.left, scope)) push(line(n.right.getStart(sf)), { name: n.left.text, member: n.right.text, kind: kindOf(n) });
    } else if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      // <Foo /> is an identifier tag name and is visited below; <foo.Bar /> is a property access.
    }
    ts.forEachChild(n, (c) => visit(c, scope));
  };
  visit(sf, null);
  return info;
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
