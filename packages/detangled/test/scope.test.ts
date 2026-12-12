// Which references are to the file's own top-level names, and which to a name bound closer
// in: one case per rule of languages/scope.ts and its two users.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { languageOf } from '../src/languages/index.js';

/** The lines (1-based) that refer to `name`, with the module a local import gives it. */
function uses(path: string, code: string, name: string): string[] {
  const info = languageOf(path)!.analyze(path, code, true);
  return [...info.refsByLine].flatMap(([ln, refs]) => (refs.some((r) => r.name === name)
    ? [`${ln}${refs.map((r) => (r.name === name && r.from ? ` ${r.from.spec}:${r.from.imported}` : '')).find(Boolean) ?? ''}`] : []));
}
const ts = (name: string, code: string) => uses('a.ts', code, name);
const py = (name: string, code: string) => uses('a.py', code, name);

test('scope, TypeScript: parameters, locals and destructuring hide a top-level name', () => {
  assert.deepEqual(ts('x', "import { x } from './x';\nfunction f(x: number) { return x; }\nconst g = (x = 1) => x;\nconst h = () => x;"), ['1', '4']);
  assert.deepEqual(ts('x', "import { x } from './x';\nfunction f() {\n  const { a: [x] } = q;\n  return x.y;\n}\nx.y;"), ['1', '6']);
  assert.deepEqual(ts('x', "import { x } from './x';\nfunction f() {\n  g({ x });\n  return { x: 1 };\n}"), ['1', '3'], 'shorthand is a use, a key is not');
});

test('scope, TypeScript: a block hides only within itself; var and function reach further', () => {
  assert.deepEqual(ts('x', "import { x } from './x';\nfunction f() {\n  if (a) {\n    const x = 1;\n    x;\n  }\n  x;\n}"), ['1', '7']);
  assert.deepEqual(ts('x', "import { x } from './x';\nfunction f() {\n  x;\n  if (a) {\n    var x = 1;\n  }\n}\nx;"), ['1', '8']);
  assert.deepEqual(ts('x', "import { x } from './x';\nfunction f() {\n  x();\n  function x() {}\n}"), ['1']);
  assert.deepEqual(ts('x', "import { x } from './x';\nfor (const x of y) x;\ntry {} catch (x) { x; }\nswitch (1) { case 1: let x; x; }\nx;"), ['1', '5']);
});

test('scope, TypeScript: types and values are told apart', () => {
  assert.deepEqual(ts('User', "import { User } from './x';\nfunction f(User: string) {\n  let u: User;\n  return User;\n}"), ['1', '3']);
  assert.deepEqual(ts('T', "import { T } from './x';\nfunction f<T>(a: T): T { return a; }\ntype M = { [T in K]: T };\ntype C<A> = A extends (infer T)[] ? T : never;\ntype U = T;"), ['1', '5']);
  assert.deepEqual(ts('A', "import { A } from './x';\nfunction f(A: any) {\n  class B extends A {}\n  class C implements A {}\n}"), ['1', '4']);
  assert.deepEqual(ts('A', "import { A } from './x';\nfunction f(A: any) {\n  let a: typeof A;\n}"), ['1']);
});

test('scope, Python: a name a function assigns anywhere is its own, unless it says otherwise', () => {
  assert.deepEqual(py('x', 'from m import x\ndef f(x): return x\ndef g(a, *x, k: int = x): return x\ng = lambda x: x\nx'), ['1', '3', '5'], 'a default is read outside');
  assert.deepEqual(py('x', 'from m import x\ndef f():\n    print(x)\n    for x, y in z: pass\ndef g():\n    global x\n    x = 1\ndef h():\n    x.y()'), ['1', '7', '9']);
  assert.deepEqual(py('x', 'from m import x\ndef f():\n    with a as (x, b): x\ndef g():\n    try: pass\n    except E as x: x\ndef h():\n    if (x := 1): x\ndef i():\n    match a:\n        case x: x'), ['1']);
  assert.deepEqual(py('x', 'from m import x\ndef f():\n    def g():\n        x = 1\n    x'), ['1', '5'], 'not what a function inside it assigns');
});

test('scope, Python: comprehensions and classes', () => {
  assert.deepEqual(py('x', 'from m import x\n[x for x in y]\n{x: 1 for x, z in y}\n[(lambda: x) for x in y]\nx'), ['1', '5']);
  assert.deepEqual(py('x', 'from m import x\nclass A:\n    a = x\n    x = x\n    b = x\n    def f(self): return x'), ['1', '3', '4', '6'], "methods don't see the class's names");
});

test('scope, Python: an import inside a function is followed from there', () => {
  assert.deepEqual(py('x', 'def f():\n    from .m import x\n    return x.y()'), ['2 .m:x', '3 .m:x']);
  assert.deepEqual(py('n', 'def f():\n    import a.b as n\n    n.g()'), ['2 a.b:*', '3 a.b:*']);
  assert.deepEqual(py('x', 'from a import x\ndef f():\n    if y:\n        from .m import x\n    def g(): return x'), ['1', '4 .m:x', '5 .m:x']);
});

test('scope, Python: type parameters', () => {
  assert.deepEqual(py('T', 'from m import T\ndef f[T](a: T) -> T: ...\nclass A[T](B[T]):\n    def g(self, a: T): ...\ndef h(a: T): ...'), ['1', '5']);
});
