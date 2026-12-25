import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { analyzeRange } from '../src/analyze.js';
import { renderDetangled } from '../src/detangled.js';
import { Repo, resolveRange } from '../src/git.js';

/** What uses each change from outside, as `symbol: as within path:line`. */
async function outside(before: Record<string, string>, after: Record<string, string | null>, worktree = false) {
  const dir = mkdtempSync(join(tmpdir(), 'detangled-'));
  try {
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
    const put = (files: Record<string, string | null>) => {
      for (const [p, text] of Object.entries(files)) {
        const at = join(dir, p);
        if (text === null) rmSync(at); else { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); }
      }
    };
    git('init', '-q');
    put(before); git('add', '.'); git('commit', '-q', '-m', 'base');
    put(after);
    if (!worktree) { git('add', '.'); git('commit', '-q', '-m', 'head'); }
    const repo = Repo.open(dir);
    const range = worktree ? resolveRange(repo, undefined, true) : resolveRange(repo, 'HEAD~1..HEAD', false);
    const a = await analyzeRange(repo, range);
    const list = [...a.outside!.uses].flatMap(([id, us]) => us.map((u) => `${id.split('#')[1]}: ${u.as} ${u.within ?? '-'} ${u.path}:${u.line}`)).sort();
    const rings = [...a.rings!.places.values()].map((p) => `${p.ring} ${p.within ?? '-'} ${p.path}:${p.line} <- ${[...p.uses].map((u) => u.split('#')[1]).sort().join(', ')}`).sort();
    return { list, rings, yaml: renderDetangled(a, range) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const LIB = 'export function price(n: number) {\n  return n;\n}\nexport function tax(n: number) {\n  return n;\n}\nexport interface Item { id: number }\nexport class Cart {\n  static add() { return 1; }\n  drop() { return 2; }\n}\nexport function old() { return 0; }\nexport function moved() { return 0; }\nexport function lonely() { return 0; }\n';
const BEFORE = {
  'src/lib.ts': LIB,
  'src/index.ts': "export { price as cost, tax } from './lib';\n",
  'src/shop.tsx': "import { price, old, moved, type Item } from './lib';\n\nexport function total(i: Item) {\n  return price(i.id) + price(2);\n}\nexport const stale = old();\nexport const kept = moved();\n",
  'src/quiet.ts': "import { tax } from './index';\nexport const t = tax(1);\nconst price = 3; // price\nexport const u = price;\n",
  'src/cart.ts': "import { Cart } from './lib';\nexport function all(c: Cart) { return c; }\nexport function one() { return Cart.add(); }\n",
  'test/shop.test.ts': "import { price } from '../src/lib';\ntest('p', () => { price(1); });\n",
};
const AFTER = {
  'src/lib.ts': LIB.replace('price(n: number) {\n  return n;', 'price(n: number) {\n  return n * 2;').replace('id: number', 'id: number; at: number')
    .replace('return 1', 'return 3').replace('export function old() { return 0; }\n', '').replace('export function moved() { return 0; }\n', '')
    .replace('lonely() { return 0', 'lonely() { return 9') + 'export function fresh() { return price(4); }\n',
  'src/other.ts': 'export function moved() { return 0; }\n',
};
const EXPECTED = [
  'Cart.add: use one src/cart.ts:3',
  'Item: type total src/shop.tsx:3',
  'old: use stale src/shop.tsx:6',
  "price: test test('p') test/shop.test.ts:2",
  'price: use total src/shop.tsx:4',
];

test('outside: uses, type mentions, tests and leftovers of a deletion, not moved or unchanged names', async () => {
  const { list, yaml } = await outside(BEFORE, AFTER);
  assert.deepEqual(list.map((l) => l.replace(/^price: test .* test\//, "price: test test('p') test/")), EXPECTED);
  assert.match(yaml, /outside: \{ use: 1, type: 0, test: 1 \}/);
  assert.match(yaml, /outside: \{ use: 1, type: 0, test: 0, deleted: true \}/);
  assert.match(yaml, /code: "return price\(i\.id\) \+ price\(2\);"/);
  // `lonely` was there before and nothing uses it; `fresh` is new, which says nothing.
  assert.equal(yaml.match(/outside: \{ use: 0, type: 0, test: 0 \}/g)?.length, 1);
});

test('outside: a member through the types that inherit it, and only the parts of a type that changed', async () => {
  const base = (n: number) => `package a;\npublic class Base {\n  public int size() { return ${n}; }\n  public int other() { return 1; }\n}\n`;
  const { list } = await outside({
    'a/Base.java': base(1),
    'a/Mid.java': 'package a;\npublic class Mid extends Base {}\n',
    'b/User.java': 'package b;\nimport a.Mid;\nclass User {\n  int go(Mid m) { return m.size(); }\n  int no(Mid m) { return m.other(); }\n  Object make() { return new Mid(); }\n}\n',
    'g/t.go': 'package g\n\ntype Rec struct {\n\tA int\n\tB int\n}\n',
    'g/u.go': 'package g\n\nfunc UseA(t Rec) int { return t.A }\n\nfunc UseB(t Rec) int { return t.B }\n',
  }, { 'a/Base.java': base(2), 'g/t.go': 'package g\n\ntype Rec struct {\n\tA int64\n\tB int\n}\n' });
  assert.deepEqual(list, ['Base.size: use User.go b/User.java:4', 'Rec: type UseB g/u.go:5', 'Rec: use UseA g/u.go:3']);
});

test('rings: what uses the change, then what uses that, each place once and no tests', async () => {
  const { rings, yaml } = await outside({
    'a.ts': 'export function alpha() {\n  return 1;\n}\nexport function near() { return alpha(); }\n',
    'b.ts': "import { alpha } from './a';\nexport function beta() { return alpha() + gamma(); }\nexport function gamma() { return beta(); }\nexport type T = ReturnType<typeof alpha>;\n",
    'c.ts': "import { beta, gamma } from './b';\nexport function delta() { return beta() + gamma(); }\nexport const top = [1].map(() => delta());\n",
    'e.ts': "import { delta } from './c';\nimport { top } from './c';\ndelta();\nexport function late() { return top; }\n",
    'far.ts': "import { late } from './e';\nexport function tooFar() { return late(); }\n",
    'x.test.ts': "import { beta } from './b';\ntest('b', () => { beta(); });\n",
  }, { 'a.ts': 'export function alpha() {\n  return 2;\n}\nexport function near() { return alpha(); }\n' });
  assert.deepEqual(rings, [
    '1 beta b.ts:2 <- alpha',
    '1 near a.ts:4 <- alpha',
    '2 delta c.ts:2 <- beta',
    '2 gamma b.ts:3 <- beta',
    '3 - e.ts:3 <- delta',
    '3 top c.ts:3 <- delta',
  ]);
  assert.match(yaml, /^reach:\n  files: 5\n  capped: false\n  places:\n    - \{ id: r1, ring: 1, .*uses: \[n\d+_alpha\]/m);
});

test('outside: the working tree is searched as it is', async () => {
  const { list } = await outside(BEFORE, { ...AFTER, 'src/shop.tsx': "import { price } from './lib';\nexport const z = 1;\n" }, true);
  assert.ok(!list.some((l) => l.includes('stale') || l.includes('total')), list.join('\n'));
});
