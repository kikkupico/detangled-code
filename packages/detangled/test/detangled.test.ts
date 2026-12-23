import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeRange } from '../src/analyze.js';
import { diff, parseDiff, Repo, resolveRange, unquotePath } from '../src/git.js';
import { listGraphs, saveGraph } from '../src/library.js';
import { renderJson } from '../src/render.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '../src/cli.js');

function repo(files: Record<string, string>): { dir: string; commit(files: Record<string, string | null>, msg: string): void } {
  const dir = mkdtempSync(join(tmpdir(), 'detangled-test-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'test');
  const commit = (fs: Record<string, string | null>, msg: string) => {
    for (const [p, c] of Object.entries(fs)) {
      if (c === null) { rmSync(join(dir, p)); continue; }
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), c);
    }
    g('add', '-A');
    g('commit', '-q', '-m', msg);
  };
  commit(files, 'base');
  return { dir, commit };
}

/** The parent ids of a YAML `parents: [...]` list. */
const ids = (list: string) => [...list.matchAll(/id: (\w+)/g)].map((m) => m[1]);

interface Item { index: number; symbol: string; file: string; cycle: number | null; analyzed: boolean; dependsOn: { index: number; via: string[] }[] }

function run(dir: string, ...args: string[]): { order: Item[]; stats: Record<string, number> } {
  return JSON.parse(execFileSync('node', [CLI, '--format', 'json', ...args], { cwd: dir, encoding: 'utf8' }));
}

test('orders definitions before uses, groups cycles, puts tests last', () => {
  const r = repo({
    'tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }\n',
    'src/types.ts': 'export const VERSION = 1;\n',
    'src/models/index.ts': "export * from './account';\n",
    'src/models/account.ts': 'export const placeholder = 0;\n',
    'README.md': '# demo\n',
  });
  execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: r.dir });
  r.commit({
    'src/types.ts': 'export const VERSION = 1;\n\n/** A person. */\nexport interface User {\n  name: string;\n}\n',
    'src/format.ts': "import type { User } from './types.js';\n\nexport function formatName(u: User): string {\n  return u.name.toUpperCase();\n}\n",
    'src/models/account.ts': 'export const placeholder = 0;\n\nexport class Account {\n  balance(): number {\n    return 0;\n  }\n}\n',
    'src/parity.ts': 'export function isEven(n: number): boolean {\n  return n === 0 ? true : isOdd(n - 1);\n}\n\nexport function isOdd(n: number): boolean {\n  return n === 0 ? false : isEven(n - 1);\n}\n',
    'src/app.ts': "import { formatName } from './format';\nimport { Account } from './models';\nimport * as parity from '@/parity';\n\nexport function main(): string {\n  const a = new Account();\n  return formatName({ name: 'x' }) + a.balance() + parity.isEven(2);\n}\n",
    'test/format.test.ts': "import { formatName } from '../src/format';\n\nformatName({ name: 'y' });\n",
    'README.md': '# demo\n\nNow with users.\n',
  }, 'feature');

  const { order, stats } = run(r.dir);
  const at = (sym: string, file?: string) => {
    const i = order.find((o) => o.symbol === sym && (!file || o.file === file));
    assert.ok(i, `missing ${sym}`);
    return i;
  };
  const before = (a: Item, b: Item) => assert.ok(a.index < b.index, `${a.symbol} (#${a.index}) should come before ${b.symbol} (#${b.index})`);

  assert.equal(order[0].symbol, 'User', 'types come first');
  before(at('User'), at('formatName'));
  before(at('formatName'), at('main'));
  before(at('Account'), at('main'));
  before(at('isEven'), at('main'));
  assert.ok(at('main').dependsOn.some((d) => d.via.includes('Account')), 'resolved through the barrel export');
  assert.ok(at('main').dependsOn.some((d) => d.via.includes('isEven')), 'resolved through the tsconfig path alias and namespace import');
  assert.ok(at('isEven').cycle !== null && at('isEven').cycle === at('isOdd').cycle, 'mutual recursion is one cycle');
  assert.equal(at('Account').symbol, 'Account', 'a new class is reviewed whole, not member by member');
  assert.ok(!order.some((o) => o.symbol === 'Account.balance'));

  const code = order.filter((o) => o.analyzed);
  assert.equal(code[code.length - 1].file, 'test/format.test.ts', 'tests come last');
  assert.equal(order[order.length - 1].file, 'README.md');
  assert.equal(order[order.length - 1].analyzed, false);
  assert.equal(stats.cycles, 1);

  const yaml = execFileSync('node', [CLI, '--format', 'yaml'], { cwd: r.dir, encoding: 'utf8' });
  const keys = [...yaml.matchAll(/^  ([a-z0-9_]+):$/gm)].map((m) => m[1]);
  const index = (id: string) => Number(/^n(\d+)_/.exec(id)?.[1] ?? 0);
  for (const m of yaml.matchAll(/^  ([a-z0-9_]+):\n(?:    .*\n|\n|      .*\n)*?    parents: \[(.*)\]$/gm)) {
    for (const p of ids(m[2])) {
      assert.ok(keys.includes(p), `yaml parent ${p} of ${m[1]} is declared`);
      if (m[1].startsWith('n')) assert.ok(index(p) < index(m[1]), `yaml edge ${p} -> ${m[1]} points back in the reading order`);
    }
  }
  assert.match(yaml, /not drawn: it would close a dependency cycle\): \[is(Even|Odd)\]\(node:n\d+_is(even|odd)\)/, 'the edge closing the cycle is named, not dropped');
  assert.ok(keys.includes('file_src_models_account_ts') && keys.includes('dir_src'), 'groups are keyed by full path');
  // A folder whose only change is one code file gets no box of its own around the file's.
  assert.ok(!keys.includes('dir_src_models') && !keys.includes('dir_test'), 'single-file folders are collapsed');
  assert.match(yaml, /^  file_src_models_account_ts:\n(?:    .*\n|      .*\n|\n)*?    parents: \[\]\n  \w+:/m, 'a collapsed file stands at the top level');
  assert.match(yaml, /^  file_src_models_account_ts:\n    title: "src\/models\/account.ts"\n    short_title: "models\/account.ts"$/m, 'and keeps its folder in its short name');
  assert.match(yaml, /^  file_src_format_ts:\n(?:    .*\n|      .*\n|\n)*?    group: dir_src$/m, 'a file in a shared folder stays in it');

  // meta.change: every file of the diff, sized and sorted into a role, opening a real node.
  const files = [...yaml.matchAll(/^      - \{ path: "([^"]+)", status: (\w+), added: (\d+), removed: (\d+), decls: (\d+), role: (\w+)(?:, binary: true)?(?:, node: (\w+))? \}$/gm)];
  assert.equal(files.length, stats.files, 'one row per file of the diff');
  const role = (path: string) => files.find((f) => f[1] === path)?.[6];
  assert.equal(role('test/format.test.ts'), 'test');
  assert.equal(role('README.md'), 'other');
  assert.equal(role('src/models/account.ts'), 'source');
  for (const f of files) assert.ok(!f[7] || keys.includes(f[7]), `file ${f[1]} opens declared node ${f[7]}`);
  assert.ok(files.some((f) => Number(f[3]) > 0), 'lines are counted');
  assert.doesNotMatch(yaml, /^    url: /m, 'a local range links nowhere');

  // Every edge says how the child refers to the parent: all the ways, strongest first.
  const rel = (child: RegExp, parent: RegExp) => {
    const m = [...yaml.matchAll(/^  (n\d+_\w+):\n(?:    .*\n|\n|      .*\n)*?    parents: \[(.*)\]$/gm)].find((x) => child.test(x[1]))!;
    return [...m[2].matchAll(/\{ id: (\w+), rel: \[([^\]]*)\]/g)].find((x) => parent.test(x[1]))?.[2];
  };
  assert.equal(rel(/_formatname$/, /_user$/), 'uses-type', 'a type in a parameter');
  assert.equal(rel(/_main$/, /_formatname$/), 'calls');
  assert.equal(rel(/_main$/, /_account$/), 'calls', 'new counts as a call');
  assert.ok(yaml.includes('rel: [tests, calls, imports]'), 'a test that imports and calls it tests it, and keeps the rest');
  assert.ok(yaml.includes('rel: [imports]'), 'an import line imports');

  // The reading orders: five of them, each naming every change exactly once and no group.
  const changeIds = keys.filter((k) => /^n\d+_/.test(k));
  const tours = new Map([...yaml.matchAll(/^    - title: "([^"]+)"\n      nodes: \[(.*)\]$/gm)].map((m) => [m[1], m[2].split(', ')]));
  // Bottom up first: the order a graph opens on, and the one the terminal prints.
  assert.deepEqual([...tours.keys()], ['Bottom up', 'Top down', 'File order', 'Smallest first', 'Largest first']);
  for (const [name, seq] of tours) assert.deepEqual([...seq].sort(), [...changeIds].sort(), `${name} covers every change once`);
  const nodeText = (id: string) => new RegExp(`^  ${id}:\n    title: "([^"]*)"\n(?:    .*\n)*?      \`([^\`]+)\`(?: · \\+(\\d+) −(\\d+))?`, 'm').exec(yaml)!;
  const drawn = [...yaml.matchAll(/^  (n\d+_\w+):\n(?:    .*\n|\n|      .*\n)*?    parents: \[(.*)\]$/gm)]
    .flatMap((m) => ids(m[2]).map((p) => [p, m[1]] as const));
  assert.ok(drawn.length > 3);
  const pos = (name: string) => new Map(tours.get(name)!.map((id, i) => [id, i]));
  const up = pos('Bottom up'), down = pos('Top down');
  for (const [dep, user] of drawn) {
    assert.ok(up.get(dep)! < up.get(user)!, `bottom up reads ${dep} before ${user}, which uses it`);
    // Inside a cycle each uses the other, so either way round one is read first.
    // Import lines and tests are read last, whatever they use.
    if (!/is(even|odd)|_imports/.test(user)) assert.ok(down.get(user)! < down.get(dep)!, `top down reads ${user} before ${dep}, which it uses`);
  }
  // A test is read right after the code it exercises, not at the end: the viewer can send
  // tests last, but only an order that has them in place can be read the other way.
  for (const name of ['Bottom up', 'Top down']) {
    const seq = tours.get(name)!;
    const t = seq.findIndex((id) => id === changeIds.find((k) => /^n\d+_imports/.test(k) && /test\/format\.test\.ts/.test(nodeText(k)[2])));
    assert.equal(seq[t - 1], changeIds.find((k) => k.includes('formatname')), `${name}: the test follows formatName, the one thing it uses`);
  }
  // Depth first, so a helper sits next to its only caller rather than a layer away from it.
  const fmt = tours.get('Bottom up')!.findIndex((id) => id.includes('formatname'));
  assert.ok(tours.get('Bottom up')![fmt + 1].includes('main') || tours.get('Bottom up')![fmt - 1].includes('user'), 'bottom up keeps a helper beside its caller');
  const paths = tours.get('File order')!.map((id) => nodeText(id)[2].split(':')[0]);
  assert.deepEqual(paths, [...paths].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)), 'file order follows the paths');
  const sizes = (name: string) => tours.get(name)!.map((id) => { const m = nodeText(id); return Number(m[3] ?? 0) + Number(m[4] ?? 0); });
  const small = sizes('Smallest first'), large = sizes('Largest first');
  assert.ok(small.every((n, i) => i === 0 || n === 0 || n >= small[i - 1]), `smallest first grows: ${small}`);
  assert.ok(large.every((n, i) => i === 0 || n === 0 || n <= large[i - 1]), `largest first shrinks: ${large}`);
  assert.ok(small[0] < small[small.length - 1] || small.includes(0), 'sizes differ, so the size orders are tested at all');
  assert.doesNotMatch(yaml, /^    title: "\d+\. /m, 'titles carry no position: there is no one order to number them by');

  const again = run(r.dir);
  assert.deepEqual(again.order.map((o) => o.symbol), order.map((o) => o.symbol), 'deterministic');
});

test('a change that names another without using it is linked by name', () => {
  const r = repo({
    'src/widget.ts': 'export function makeWidget() {\n  return 1;\n}\n',
    'src/client.ts': '/**\n * A client.\n */\nexport function createClient() {\n  return 0;\n}\n',
    'docs/widget.md': '# Widgets\n',
  });
  r.commit({
    'src/widget.ts': 'export function makeWidget() {\n  return 2;\n}\n\nexport function run() {\n  return 3;\n}\n',
    // The doc example calls makeWidget; the code does not import it. `run` is too short a
    // word to link on its name alone.
    'src/client.ts': '/**\n * A client.\n * @example createClient(); makeWidget(); run();\n */\nexport function createClient() {\n  return 0;\n}\n',
    'docs/widget.md': '# Widgets\n\nCall `makeWidget()` to get one.\n',
  }, 'change');
  const yaml = execFileSync('node', [CLI, '--format', 'yaml', 'HEAD~1'], { cwd: r.dir, encoding: 'utf8' });
  const parentsOf = (title: string) => new RegExp(`^  \\w+:\\n    title: "${title}"\\n(?:    .*\\n|      .*\\n|\\n)*?    parents: \\[(.*)\\]$`, 'm').exec(yaml)?.[1];
  const make = /^  (n\d+_makewidget):$/m.exec(yaml)![1];
  assert.equal(parentsOf('function createClient'), `{ id: ${make}, rel: [names], note: "in a comment" }`);
  assert.equal(parentsOf('docs/widget.md'), `{ id: ${make}, rel: [names], note: "in the text" }`);
  assert.doesNotMatch(parentsOf('function createClient')!, /_run\b/, 'a short name is not a link');
  const up = /- title: "Bottom up"\n      nodes: \[(.*)\]/.exec(yaml)![1].split(', ');
  assert.ok(up.indexOf(make) < up.findIndex((id) => id.includes('createclient')), 'read after what it names');
});

test('an edge says when one change extends or implements another', () => {
  const r = repo({ 'src/a.ts': 'export const x = 1;\n' });
  r.commit({
    'src/shape.ts': 'export interface Shape {\n  area(): number;\n}\n\nexport class Base {\n  name = "base";\n}\n',
    'src/square.ts': "import { Base, Shape } from './shape';\n\nexport class Square extends Base implements Shape {\n  area() {\n    return 4;\n  }\n}\n",
  }, 'change');
  const yaml = execFileSync('node', [CLI, '--format', 'yaml', 'HEAD~1'], { cwd: r.dir, encoding: 'utf8' });
  const square = /^  n\d+_square:\n(?:    .*\n|      .*\n|\n)*?    parents: \[(.*)\]$/m.exec(yaml)![1];
  assert.match(square, /\{ id: n\d+_base, rel: \[extends\] \}/);
  assert.match(square, /\{ id: n\d+_shape, rel: \[extends\] \}/, 'implements counts as extends');
});

test('a link that comes from naming a class says so, and one that names the member does not', () => {
  const store = (v: string) => `export class Store {\n  static open() {\n    return ${v};\n  }\n\n  get() {\n    return ${v};\n  }\n}\n`;
  const r = repo({ 'src/store.ts': store('1'), 'src/use.ts': "import { Store } from './store';\n" });
  r.commit({
    'src/store.ts': store('2'),
    'src/use.ts': "import { Store } from './store';\nexport function typed(s: Store) {\n  return s;\n}\nexport function opened() {\n  return Store.open();\n}\n",
  }, 'change');
  const yaml = execFileSync('node', [CLI, '--format', 'yaml', 'HEAD~1'], { cwd: r.dir, encoding: 'utf8' });
  const parentsOf = (title: string) => new RegExp(`    title: "${title}"\\n(?:    .*\\n|      .*\\n|\\n)*?    parents: \\[(.*)\\]`).exec(yaml)![1];
  assert.match(parentsOf('function typed'), /^\{ id: \w+_open, rel: \[uses-type\], via: "Store" \}, \{ id: \w+_get, rel: \[uses-type\], via: "Store" \}$/);
  assert.match(parentsOf('function opened'), /^\{ id: \w+_open, rel: \[calls\] \}, \{ id: \w+_get, rel: \[calls\], via: "Store" \}$/);
});

test('terminal output in a diff does not break the graph file', () => {
  const r = repo({ 'out.golden': 'a\n' });
  r.commit({ 'out.golden': 'x\u001b[2K\rmore\nwindows line\r\n' }, 'change');
  const yaml = execFileSync('node', [CLI, '--format', 'yaml', 'HEAD~1'], { cwd: r.dir, encoding: 'utf8' });
  assert.doesNotMatch(yaml, /\u001b|\r(?!\n)/, 'YAML ends a line at a lone carriage return');
  assert.match(yaml, /^ {6}\+x�\[2K�more$/m);
});

test('splits a modified class by member and tracks removals', () => {
  const r = repo({
    'src/store.ts': 'export class Store {\n  get(k: string) {\n    return k;\n  }\n\n  put(k: string) {\n    return k;\n  }\n}\n',
    'src/old.ts': "import { Store } from './store';\nexport function legacy() {\n  return new Store().get('a');\n}\n",
    'src/use.ts': "import { Store } from './store';\nexport const s = new Store();\n",
  });
  r.commit({
    'src/store.ts': 'export class Store {\n  get(k: string) {\n    return k.trim();\n  }\n\n  put(k: string) {\n    return k;\n  }\n\n  both(k: string) {\n    return this.get(k);\n  }\n}\n',
    'src/old.ts': null,
    'src/use.ts': "import { Store } from './store';\nexport const s = new Store();\nexport const t = s.get(' b ');\n",
  }, 'change');
  const { order } = run(r.dir, 'HEAD~1');
  assert.deepEqual(order.filter((o) => o.file === 'src/store.ts').map((o) => o.symbol), ['Store.get', 'Store.both'], 'file then line order');
  const get = order.find((o) => o.symbol === 'Store.get')!;
  assert.ok(get, 'member-level node for a modified class');
  assert.ok(!order.some((o) => o.symbol === 'Store.put'), 'untouched member is not a node');
  const both = order.find((o) => o.symbol === 'Store.both')!;
  assert.ok(both, 'new member of an existing class is its own node');
  assert.deepEqual(both.dependsOn.map((d) => d.index), [get.index], 'this.get() resolves to the changed member only');
  const legacy = order.find((o) => o.symbol === 'legacy')!;
  assert.ok(legacy, 'deleted function is a node');
  assert.ok(legacy.dependsOn.some((d) => d.index === get.index), 'removed code that used Store depends on the Store change');
});

test('worktree mode sees uncommitted edits', () => {
  const r = repo({ 'a.ts': 'export const a = 1;\n', 'b.ts': "import { a } from './a';\nexport const b = a;\n" });
  writeFileSync(join(r.dir, 'a.ts'), 'export const a = 2;\n');
  writeFileSync(join(r.dir, 'b.ts'), "import { a } from './a';\nexport const b = a + 1;\n");
  const { order } = run(r.dir, '--worktree');
  assert.deepEqual(order.map((o) => o.symbol), ['a', 'b']);
  assert.deepEqual(order[1].dependsOn.map((d) => d.via), [['a']]);
});

test('diff parser does not mistake a removed "-- x" line for a file header', () => {
  const files = parseDiff([
    'diff --git a/x.sql b/x.sql',
    '--- a/x.sql',
    '+++ b/x.sql',
    '@@ -2,2 +2 @@ head',
    '--- comment',
    '-+++ odd',
    '+select 1;',
    '\\ No newline at end of file',
    'diff --git a/new.ts b/new.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/new.ts',
    '@@ -0,0 +1 @@',
    '+export {};',
  ].join('\n'));
  assert.equal(files.length, 2);
  assert.equal(files[0].path, 'x.sql');
  assert.deepEqual(files[0].hunks[0].lines, ['--- comment', '-+++ odd', '+select 1;', '\\ No newline at end of file']);
  assert.equal(files[1].status, 'added');
  assert.equal(files[1].oldPath, null);
});

test('html format is one self-contained page whose data matches the analysis', () => {
  const r = repo({ 'a.ts': 'export const a = 1;\n', 'b.ts': "import { a } from './a';\nexport const b = a;\n" });
  r.commit({
    'a.ts': 'export const a = 2;\n',
    'b.ts': "import { a } from './a';\nexport const b = a + '</script><script>alert(1)</script>';\n",
  }, 'change');
  const html = execFileSync('node', [CLI, '--format', 'html', 'HEAD~1'], { cwd: r.dir, encoding: 'utf8' });
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.equal(html.match(/<script\b/g)?.length, 2, 'file content cannot open or close a script element');
  assert.ok(!/\b(src|href)=["']?(https?:)?\/\//.test(html), 'loads nothing from the network');
  const m = html.match(/<script type="application\/json" id="detangled-data">(.*?)<\/script>/s);
  assert.ok(m, 'embedded data block');
  const data = JSON.parse(m[1]) as { nodes: { i: number; name: string; deps: { i: number }[]; slices: { lines: string[] }[] }[] };
  assert.deepEqual(data.nodes.map((n) => n.name), ['a', 'b']);
  assert.deepEqual(data.nodes[1].deps.map((d) => d.i), [1]);
  assert.ok(data.nodes[1].slices[0].lines.some((l) => l.includes('</script>')), 'diff lines survive escaping intact');
  const client = html.match(/<script>(.*?)<\/script>/s)![1];
  assert.doesNotThrow(() => new Function(client), 'page script parses');
});

test('python: orders through packages, re-exports, submodule imports and self', () => {
  const r = repo({
    'app/__init__.py': '',
    'app/models.py': 'class User:\n    def name(self):\n        return "x"\n',
    'app/utils.py': 'X = 1\n',
    'app/service.py': 'Y = 1\n',
  });
  r.commit({
    'app/__init__.py': 'from .models import User\n',
    'app/models.py': 'class User:\n    def name(self):\n        return "x"\n\n    def display(self):\n        return self.initials\n\n    @property\n    def initials(self):\n        # first letter\n        return self.name()[0]\n',
    'app/utils.py': 'X = 1\n\n\ndef slugify(s: str) -> str:\n    return s.lower()\n',
    'app/service.py': 'from app import User\nfrom . import utils\n\nY = 1\n\n\ndef create(name: str) -> User:\n    u = User()\n    return utils.slugify(u.display())\n',
    'tests/test_service.py': 'from app.service import create\n\n\ndef test_create():\n    assert create("x")\n',
  }, 'feature');

  const { order } = run(r.dir, 'HEAD~1');
  const at = (sym: string) => {
    const i = order.find((o) => o.symbol === sym);
    assert.ok(i, `missing ${sym}: ${order.map((o) => o.symbol).join(', ')}`);
    return i;
  };
  const before = (a: string, b: string) => assert.ok(at(a).index < at(b).index, `${a} should come before ${b}`);

  assert.ok(!order.some((o) => o.symbol === 'User'), 'a decorated method belongs to its member, not to the class');
  before('User.initials', 'User.display');
  assert.ok(at('User.display').dependsOn.some((d) => d.via.includes('User.initials')), 'self.member is an exact reference');
  before('slugify', 'create');
  assert.ok(at('create').dependsOn.some((d) => d.via.includes('slugify')), '`from . import utils` then utils.slugify()');
  assert.ok(at('create').dependsOn.some((d) => d.via.includes('User')), 'resolved through the package __init__.py');
  const code = order.filter((o) => o.analyzed);
  assert.equal(code[code.length - 1].file, 'tests/test_service.py', 'tests come last');
});

test('python: relative imports up a level, src layout and module aliases', () => {
  const r = repo({
    'src/lib/__init__.py': '',
    'src/lib/helpers.py': 'A = 1\n',
    'src/lib/core/__init__.py': '',
    'src/lib/core/engine.py': 'B = 1\n',
    'scripts/run.py': 'C = 1\n',
  });
  r.commit({
    'src/lib/helpers.py': 'A = 1\n\n\ndef clamp(v):\n    return max(0, v)\n',
    'src/lib/core/engine.py': 'from ..helpers import clamp\n\nB = 1\n\n\ndef start():\n    return clamp(B)\n',
    'scripts/run.py': 'import lib.core.engine as eng\n\nC = 1\n\n\ndef main():\n    eng.start()\n',
  }, 'feature');

  const { order } = run(r.dir, 'HEAD~1');
  const at = (sym: string) => order.find((o) => o.symbol === sym)!;
  assert.ok(at('clamp').index < at('start').index && at('start').index < at('main').index, order.map((o) => o.symbol).join(', '));
  assert.ok(at('start').dependsOn.some((d) => d.via.includes('clamp')), 'from ..helpers import clamp');
  assert.ok(at('main').dependsOn.some((d) => d.via.includes('start')), 'import lib.core.engine as eng, found under src/');
});

test('python: a # comment that names another change links to it; a * line is not a comment', () => {
  const r = repo({
    'pkg/widget.py': 'def make_widget():\n    return 1\n',
    'pkg/client.py': 'def create_client():\n    return 0\n',
  });
  r.commit({
    'pkg/widget.py': 'def make_widget():\n    return 2\n',
    'pkg/client.py': 'def create_client():\n    # Build one with make_widget() first.\n    return 0\n\n\n'
      + 'def combine(other):\n    return list(\n        *other.make_widget(),\n    )\n',
  }, 'change');
  const yaml = execFileSync('node', [CLI, '--format', 'yaml', 'HEAD~1'], { cwd: r.dir, encoding: 'utf8' });
  const parentsOf = (title: string) => new RegExp(`^  \\w+:\\n    title: "${title}"\\n(?:    .*\\n|      .*\\n|\\n)*?    parents: \\[(.*)\\]$`, 'm').exec(yaml)?.[1];
  const make = /^  (n\d+_make_widget):$/m.exec(yaml)![1];
  assert.equal(parentsOf('function create_client'), `{ id: ${make}, rel: [names], note: "in a comment" }`);
  assert.equal(parentsOf('function combine'), '', 'a method of the same name on another object is not a mention');
});

test('patch shows unchanged lines around each change, up to the next change', () => {
  const body = (y: string, ret: string) => [
    'export function a() {', '  return 1;', '}', '',
    'export function b() {', '  const x = a();', `  const y = ${y};`, '  const z = 3;', `  return ${ret};`, '}', '',
    'export const p = 1;', 'export const q = 2;', 'export const r = 3;', '',
    'export function c() {', '  return b();', '}', '',
  ].join('\n');
  const r = repo({ 'm.ts': body('2', 'x + y + z').replace('= 1;', '= 0;').replace('r = 3', 'r = 0'), 'gone.ts': 'export const old = 1;\n' });
  execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: r.dir });
  r.commit({ 'm.ts': body('20', 'x + y + z + 1'), 'gone.ts': null }, 'feature');
  const patch = (...args: string[]) => execFileSync('node', [CLI, '-p', '--no-color', ...args], { cwd: r.dir, encoding: 'utf8' });
  const section = (out: string, title: string) => {
    const s = out.slice(out.indexOf(title));
    return s.slice(s.indexOf('\n') + 1, s.indexOf('\n\n')).split('\n');
  };

  const out = patch();
  // b's two edits are one block: three lines above, the line between, and below them
  // the two lines before p's change.
  assert.deepEqual(section(out, 'function b'), [
    '@@ -4,8 +4,8 @@ m.ts', ' ', ' export function b() {', '   const x = a();',
    '-  const y = 2;', '+  const y = 20;', '   const z = 3;', '-  return x + y + z;', '+  return x + y + z + 1;',
    ' }', ' ',
  ]);
  // p's context stops at q's line above r, which changed too, and r's at p's line.
  assert.deepEqual(section(out, 'variable p'), [
    '@@ -10,4 +10,4 @@ m.ts', ' }', ' ', '-export const p = 0;', '+export const p = 1;', ' export const q = 2;',
  ]);
  assert.deepEqual(section(out, 'variable r'), [
    '@@ -13,5 +13,5 @@ m.ts', ' export const q = 2;', '-export const r = 0;', '+export const r = 3;', ' ', ' export function c() {', '   return b();',
  ]);
  // A deleted file has nothing unchanged around it.
  assert.deepEqual(section(out, 'gone.ts'), ['@@ -1,1 +0,0 @@ gone.ts', '-export const old = 1;']);
  // --context 0 shows only the changed lines.
  assert.deepEqual(section(patch('-U', '0'), 'variable p'), ['@@ -12,1 +12,1 @@ m.ts', '-export const p = 0;', '+export const p = 1;']);
});

test('paths git quotes, and paths only the "diff --git" line names, come through as they are', () => {
  const r = repo({ 'a.txt': 'x\n' });
  r.commit({
    'we"ird.ts': 'export const one = 1;\n',
    'tab\there.ts': "import { one } from './we\"ird';\nexport const two = one;\n",
    'empty"q.txt': '',
    'x b/y.txt': '',
  }, 'odd names');
  const { order, stats } = run(r.dir, 'HEAD~1');
  assert.equal(stats.files, 4);
  assert.deepEqual([...new Set(order.map((o) => o.file))].sort(), ['empty"q.txt', 'tab\there.ts', 'we"ird.ts', 'x b/y.txt']);
  assert.ok(order.find((o) => o.symbol === 'two')!.dependsOn.some((d) => d.via.includes('one')), 'resolves through a quoted path');

  // A change of mode alone has no ---/+++ lines either.
  execFileSync('git', ['update-index', '--chmod=+x', 'we"ird.ts', 'x b/y.txt'], { cwd: r.dir });
  execFileSync('git', ['commit', '-q', '-m', 'mode'], { cwd: r.dir });
  const yaml = execFileSync('node', [CLI, 'HEAD~1', '-f', 'yaml'], { cwd: r.dir, encoding: 'utf8' });
  assert.match(yaml, /path: "we\\"ird\.ts", status: modified/);
  assert.match(yaml, /path: "x b\/y\.txt", status: modified/);

  assert.equal(unquotePath('"caf\\303\\251 \\\\ \\"x\\""'), 'café \\ "x"');
  const [renamed] = parseDiff('diff --git "a/o\\tld.ts" b/new.ts\nsimilarity index 100%\nrename from "o\\tld.ts"\nrename to new.ts\n');
  assert.deepEqual([renamed.oldPath, renamed.newPath, renamed.status], ['o\tld.ts', 'new.ts', 'renamed']);
});

test('says what is wrong in plain words', () => {
  const fails = (dir: string, ...args: string[]): string => {
    try {
      execFileSync('node', [CLI, ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) } });
    } catch (e) { return (e as { stderr: string }).stderr; }
    return assert.fail(`${args.join(' ')} should fail`);
  };
  const bare = mkdtempSync(join(tmpdir(), 'detangled-none-'));
  assert.match(fails(bare), /^detangled: not a git repository: /);
  assert.match(fails(bare, '-C', join(bare, 'gone')), /^detangled: no such directory: /);
  execFileSync('git', ['init', '-q'], { cwd: bare });
  assert.match(fails(bare), /^detangled: this repository has no commits yet$/m);

  const r = repo({ 'a.ts': 'export const a = 1;\n' });
  execFileSync('git', ['checkout', '-q', '--orphan', 'other'], { cwd: r.dir });
  r.commit({ 'b.ts': 'export const b = 1;\n' }, 'other');
  assert.match(fails(r.dir, 'main...other'), /^detangled: no common commit between main and other/);
  assert.match(fails(r.dir, '-w', 'main..other'), /the range can't also end at other/);

  assert.match(execFileSync('node', [CLI, '--version'], { encoding: 'utf8' }), /^\d+\.\d+\.\d+\n$/);
});

test('a range with no changes says so, and is still a valid graph', () => {
  const r = repo({ 'a.ts': 'export const a = 1;\n' });
  const out = (...args: string[]) => execFileSync('node', [CLI, 'HEAD..HEAD', ...args], { cwd: r.dir, encoding: 'utf8' });
  assert.match(out(), /No changes in this range\./);
  assert.match(out('-f', 'yaml'), /^nodes: \{\}$/m);
});

test('a local that hides a changed name is not a use of it, and a local import is', () => {
  const r = repo({ 'a.ts': 'export const user = 1;\n', 'b.ts': "import { user } from './a';\nexport const z = user;\n", 'm.py': 'def load(): return 1\n', 'n.py': '' });
  r.commit({
    'a.ts': 'export const user = 2;\n',
    'b.ts': "import { user } from './a';\nexport const z = user;\nexport function f(user: string) {\n  return user;\n}\n",
    'm.py': 'def load(): return 2\n',
    'n.py': 'def run():\n    from m import load\n    return load()\n',
  }, 'edit');
  const { order } = run(r.dir, 'HEAD~1');
  assert.deepEqual(order.find((o) => o.symbol === 'f')!.dependsOn, []);
  assert.deepEqual(order.find((o) => o.symbol === 'run')!.dependsOn.map((d) => d.via), [['load']]);
});

test('worktree mode includes untracked files, and leaves the index alone', () => {
  const r = repo({
    'a.ts': 'export const a = 1;\n', '.gitignore': 'ignored.ts\n',
    'moved.ts': Array.from({ length: 20 }, (_, i) => `export const m${i} = ${i};\n`).join(''),
  });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: r.dir, encoding: 'utf8' });
  writeFileSync(join(r.dir, 'a.ts'), 'export const a = 2;\n');
  mkdirSync(join(r.dir, 'a dir'));
  writeFileSync(join(r.dir, 'a dir/néw.ts'), "import { a } from '../a';\nexport const z = a;"); // no newline at the end
  writeFileSync(join(r.dir, 'data.bin'), Buffer.from([0, 1, 2, 0]));
  writeFileSync(join(r.dir, 'empty.ts'), '');
  writeFileSync(join(r.dir, 'ignored.ts'), 'export const no = 1;\n');
  renameSync(join(r.dir, 'moved.ts'), join(r.dir, 'to.ts'));
  mkdirSync(join(r.dir, 'inner'));
  execFileSync('git', ['init', '-q'], { cwd: join(r.dir, 'inner') });
  writeFileSync(join(r.dir, 'inner/x.ts'), 'export const x = 1;\n');
  const before = [g('status', '--porcelain'), g('count-objects'), g('ls-files', '-s')];

  const res = spawnSync('node', [CLI, '-w', '-f', 'json'], { cwd: r.dir, encoding: 'utf8' });
  assert.match(res.stderr, /including 4 untracked files; --no-untracked leaves them out/);
  const { order } = JSON.parse(res.stdout) as { order: Item[] };
  const z = order.find((o) => o.symbol === 'z')!;
  assert.equal(z.file, 'a dir/néw.ts');
  assert.deepEqual(z.dependsOn.map((d) => d.via), [['a']]);
  const git = Repo.open(r.dir);
  const files = diff(git, { ...resolveRange(git, undefined, true), untracked: git.untracked() });
  assert.deepEqual(files.map((f) => [f.path, f.status, f.binary]).sort(), [
    ['a dir/néw.ts', 'added', false], ['a.ts', 'modified', false], ['data.bin', 'added', true],
    ['empty.ts', 'added', false], ['to.ts', 'renamed', false],
  ]);
  assert.deepEqual([g('status', '--porcelain'), g('count-objects'), g('ls-files', '-s')], before);

  const without = spawnSync('node', [CLI, '-w', '--no-untracked'], { cwd: r.dir, encoding: 'utf8' });
  assert.equal(without.stderr, '');
  assert.match(without.stdout, /21 changes in 2 files/);
});

test('worktree mode with untracked files still sees an edit made in the second of the last add', async () => {
  const r = repo({ 'a.ts': 'export const a = 1;\n' });
  writeFileSync(join(r.dir, 'new.ts'), 'export const z = 1;\n');
  // Added and edited within one second, to the same size, and read in a later one: git
  // knows to look at the file again only from the time its index was written. (One built to
  // compare nanoseconds, as Apple's is, sees the edit either way.)
  await new Promise((done) => setTimeout(done, 1020 - (Date.now() % 1000)));
  writeFileSync(join(r.dir, 'a.ts'), 'export const a = 2;\n');
  execFileSync('git', ['add', 'a.ts'], { cwd: r.dir });
  writeFileSync(join(r.dir, 'a.ts'), 'export const a = 0;\n');
  await new Promise((done) => setTimeout(done, 1100));
  const git = Repo.open(r.dir);
  const files = diff(git, { ...resolveRange(git, undefined, true), untracked: git.untracked() });
  assert.deepEqual(files.find((f) => f.path === 'a.ts')?.hunks[0].lines, ['-export const a = 1;', '+export const a = 0;']);
});

test('a pull request URL stands for its range, in any format and outside a repository', () => {
  const r = repo({ 'a.ts': 'export const a = 1;\n' });
  const sha = (rev: string) => execFileSync('git', ['rev-parse', rev], { cwd: r.dir, encoding: 'utf8' }).trim();
  r.commit({ 'a.ts': 'export const a = 2;\n', 'b.ts': "import { a } from './a';\nexport const b = a;\n" }, 'pr');
  const tmp = mkdtempSync(join(tmpdir(), 'detangled-pr-'));
  // The two commits are in the cache already, so nothing is fetched; `gh` is a stand-in.
  mkdirSync(join(tmp, 'cache/repos/some'), { recursive: true });
  execFileSync('git', ['clone', '-q', '--no-checkout', r.dir, join(tmp, 'cache/repos/some/thing')]);
  mkdirSync(join(tmp, 'bin'));
  const view = { title: 'Add b', url: 'https://github.com/some/thing/pull/7', state: 'OPEN', headRefOid: sha('HEAD'), baseRefOid: sha('HEAD~1'), mergeCommit: null };
  writeFileSync(join(tmp, 'bin/gh'), `#!/bin/sh\ncase "$1" in pr) echo '${JSON.stringify(view)}';; api) echo ${sha('HEAD~1')};; esac\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${join(tmp, 'bin')}:${process.env.PATH}`, DETANGLED_CACHE: join(tmp, 'cache'), DETANGLED_LIBRARY: join(tmp, 'library') };
  const go = (...a: string[]) => spawnSync('node', [CLI, ...a], { cwd: tmp, encoding: 'utf8', env });

  const json = go('https://github.com/some/thing/pull/7/files', '-f', 'json');
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual((JSON.parse(json.stdout) as { order: Item[] }).order.map((o) => o.symbol), ['a', 'b', '(module)']);
  const yaml = go('https://github.com/some/thing/pull/7', '-f', 'yaml').stdout;
  assert.match(yaml, /Add b \(some\/thing#7\)/);
  const both = go('-w', 'https://github.com/some/thing/pull/7');
  assert.equal(both.status, 1);
  assert.match(both.stderr, /some\/thing#7 is a pull request/);
});

test('--open leaves a range with no changes out, and the library alone when none has any', () => {
  const r = repo({ 'a.ts': 'export const a = 1;\n' });
  const library = join(mkdtempSync(join(tmpdir(), 'detangled-lib-')), 'library');
  saveGraph({ id: 'detangled-earlier', title: 'Earlier', yaml: 'meta: {}' }, library);
  const res = spawnSync('node', [CLI, '--open', 'HEAD..HEAD', '--no-browser', '--port', '4830'], {
    cwd: r.dir, encoding: 'utf8', timeout: 20_000, env: { ...process.env, DETANGLED_LIBRARY: library },
  });
  assert.equal(res.status, 0, 'it ends instead of serving');
  assert.match(res.stderr, /HEAD\.\.HEAD: no changes, so there is nothing to open/);
  assert.deepEqual(listGraphs(library).map((g) => g.id), ['detangled-earlier']);
});

test('resolves through a package that re-exports many files, and reads each as it is', async () => {
  const names = Array.from({ length: 40 }, (_, i) => `m${String(i).padStart(2, '0')}`);
  // Contents a reader of git's batch output could trip on: empty, multibyte, no newline at
  // the end, and a line that looks like the header of the next answer.
  const body = (n: string, i: number) => (i % 4 === 0 ? '' : i % 4 === 1 ? `// héllo 世界 ${n}\nexport const ${n} = 1;\n`
    : i % 4 === 2 ? `export const ${n} = 2;` : `/*\n${'0'.repeat(40)} blob 3\n*/\nexport const ${n} = 3;\n`);
  const files: Record<string, string> = { 'src/index.ts': names.map((n) => `export * from './${n}';\n`).join('') };
  names.forEach((n, i) => { files[`src/${n}.ts`] = body(n, i); });
  const r = repo({ ...files, 'use.ts': '' });
  r.commit({
    'src/m39.ts': `/*\n${'0'.repeat(40)} blob 3\n*/\nexport const m39 = 4;\n`,
    'src/m37.ts': '// héllo 世界 m37\nexport const m37 = 5;\n',
    'use.ts': "import { m37, m39 } from './src';\nexport const sum = m37 + m39;\n",
  }, 'use two');
  const { order } = run(r.dir, 'HEAD~1');
  // Too much to read at once: the same answer, a file at a time.
  const git = Repo.open(r.dir);
  git.maxBatch = 1200;
  const range = resolveRange(git, 'HEAD~1', false);
  assert.deepEqual(JSON.parse(renderJson(await analyzeRange(git, range), range)).order, order);
  assert.deepEqual(order.find((o) => o.symbol === 'sum')!.dependsOn.flatMap((d) => d.via).sort(), ['m37', 'm39']);
  assert.deepEqual(order.map((o) => o.symbol).sort(), ['(module)', 'm37', 'm39', 'sum']);
});

test("the user's git config does not change the analysis", () => {
  const lines = (edit: Record<number, number>) => Array.from({ length: 30 }, (_, i) => `export const v${i + 1} = ${edit[i + 1] ?? i + 1};\n`).join('');
  const r = repo({ 'h.ts': lines({}), 'z.ts': 'export const z = 1;\n', '.gitattributes': '*.ts diff=upper\n', 'order': 'z.ts\n' });
  // Moved functions: the diff algorithms disagree about which of them stayed.
  const fn = (n: string) => `export function ${n}() {\n  if (x) {\n    go();\n  }\n}\n\n`;
  r.commit({ 'f.ts': fn('a') + fn('b') + fn('c') + fn('d') }, 'functions');
  r.commit({ 'h.ts': lines({ 3: 33, 6: 66, 20: 200 }), 'z.ts': 'export const z = 2;\n', 'f.ts': fn('c') + fn('new1') + fn('a') + fn('b') + fn('d') }, 'edit');
  const before = run(r.dir, 'HEAD~1');
  assert.deepEqual(before.order.filter((o) => o.file === 'h.ts').map((o) => o.symbol), ['v3', 'v6', 'v20']);
  const config = (k: string, v: string) => execFileSync('git', ['config', k, v], { cwd: r.dir });
  config('diff.interHunkContext', '5');
  config('diff.context', '8');
  config('diff.mnemonicPrefix', 'true');
  config('diff.noprefix', 'true');
  config('color.ui', 'always');
  config('diff.algorithm', 'patience');
  config('diff.indentHeuristic', 'false');
  config('diff.orderFile', join(r.dir, 'order'));
  config('diff.upper.textconv', 'tr a-z A-Z <');
  assert.deepEqual(run(r.dir, 'HEAD~1'), before);
  assert.match(execFileSync('node', [CLI, 'HEAD~1', '-p', '--no-color'], { cwd: r.dir, encoding: 'utf8' }), /^\+export const v3 = 33;$/m);
});
