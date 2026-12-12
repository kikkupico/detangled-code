// How a TypeScript import specifier finds a file: one test per rule of languages/tsmodules.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typescript } from '../src/languages/typescript.js';

/** Resolves against a repository given as its files. */
function resolver(files: Record<string, string | object>) {
  const text = new Map(Object.entries(files).map(([p, c]) => [p, typeof c === 'string' ? c : JSON.stringify(c)]));
  const read: string[] = [];
  const r = typescript.moduleResolver({
    has: (p) => text.has(p), files: () => text.keys(),
    read: (p) => { read.push(p); return text.get(p) ?? null; },
  });
  return { at: (from: string, spec: string) => r.resolveModule(from, spec), read };
}

test('modules: relative paths, with and without the extension they are written for', () => {
  const r = resolver({ 'a/x.ts': '', 'a/y/index.tsx': '', 'b.ts': '' });
  assert.equal(r.at('a/main.ts', './x'), 'a/x.ts');
  assert.equal(r.at('a/main.ts', './x.js'), 'a/x.ts');
  assert.equal(r.at('a/main.ts', './y'), 'a/y/index.tsx');
  assert.equal(r.at('a/main.ts', '../b'), 'b.ts');
  assert.equal(r.at('a/main.ts', './gone'), null);
  assert.equal(r.at('a/main.ts', 'react'), null);
});

test('modules: the tsconfig nearest the importing file decides, then those above it', () => {
  const r = resolver({
    'tsconfig.json': { compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'], '~all/*': ['shared/*'] } } },
    'src/x.ts': '', 'shared/s.ts': '', 'apps/web/src/x.ts': '', 'apps/web/main.ts': '',
    'apps/web/tsconfig.json': '// comments and trailing commas are allowed\n{ "compilerOptions": { "paths": { "@/*": ["./src/*"], } } }',
  });
  assert.equal(r.at('src/main.ts', '@/x'), 'src/x.ts');
  assert.equal(r.at('apps/web/main.ts', '@/x'), 'apps/web/src/x.ts', 'paths without a baseUrl are relative to their own config');
  assert.equal(r.at('apps/web/main.ts', '~all/s'), 'shared/s.ts');
  assert.equal(r.at('main.ts', 'shared/s'), 'shared/s.ts', 'baseUrl');
});

test('modules: a tsconfig inherits paths, each relative to the config that wrote it', () => {
  const r = resolver({
    'config/base.json': { compilerOptions: { paths: { '@lib/*': ['../lib/*'] } } },
    'app/tsconfig.json': { extends: '../config/base.json' },
    'app2/tsconfig.json': { extends: ['../config/base.json', './more.json'] },
    'app2/more.json': { compilerOptions: { paths: { '@lib/*': ['${configDir}/own/*'] } } },
    'lib/x.ts': '', 'app2/own/x.ts': '',
  });
  assert.equal(r.at('app/src/main.ts', '@lib/x'), 'lib/x.ts');
  assert.equal(r.at('app2/main.ts', '@lib/x'), 'app2/own/x.ts', 'the last config extended wins');
});

test('modules: a tsconfig that only points to the ones beside it', () => {
  const r = resolver({
    'tsconfig.json': { files: [], references: [{ path: './tsconfig.app.json' }, { path: './tsconfig.node.json' }] },
    'tsconfig.app.json': { compilerOptions: { paths: { '@/*': ['./src/*'] } } },
    'src/x.ts': '',
  });
  assert.equal(r.at('src/main.ts', '@/x'), 'src/x.ts');
});

test('modules: a package of the workspace, by name', () => {
  for (const root of [
    { 'package.json': { workspaces: ['packages/*', '!packages/old'] } },
    { 'package.json': { workspaces: { packages: ['packages/**', '!packages/old'] } } },
    { 'package.json': {}, 'pnpm-workspace.yaml': "catalog:\n  a: 1\npackages:\n  # ours\n  - 'packages/*' # all\n  - \"!packages/old\"\nonlyBuilt:\n  - x\n" },
  ] as Record<string, string | object>[]) {
    const r = resolver({
      ...root,
      'packages/core/package.json': { name: '@acme/core', main: './src/main.ts' }, 'packages/core/src/main.ts': '', 'packages/core/src/extra.ts': '',
      'packages/old/package.json': { name: '@acme/old' }, 'packages/old/index.ts': '',
      'elsewhere/package.json': { name: 'react' }, 'elsewhere/index.ts': '',
    });
    assert.equal(r.at('packages/app/src/a.ts', '@acme/core'), 'packages/core/src/main.ts');
    assert.equal(r.at('packages/app/src/a.ts', '@acme/core/src/extra'), 'packages/core/src/extra.ts');
    assert.equal(r.at('packages/app/src/a.ts', '@acme/old'), null, 'left out of the workspace');
    assert.equal(r.at('packages/app/src/a.ts', 'react'), null, 'not a package of the workspace');
  }
});

test('modules: a name two packages of the workspace share is left alone', () => {
  const r = resolver({
    'package.json': { workspaces: ['*'] },
    'a/package.json': { name: 'x' }, 'a/index.ts': '', 'b/package.json': { name: 'x' }, 'b/index.ts': '',
  });
  assert.equal(r.at('c/main.ts', 'x'), null);
  assert.equal(r.at('a/main.ts', 'x'), 'a/index.ts', 'but a package knows itself');
});

test('modules: what a package exports, and the source behind what it builds', () => {
  const r = resolver({
    'package.json': { workspaces: ['p/*'] },
    'p/built/package.json': {
      name: 'built',
      exports: {
        '.': { types: './dist/index.d.ts', import: './dist/index.mjs' },
        './deep': { import: { default: './dist/esm/deep/index.js' } },
        './adapters/*': './dist/adapters/*.js',
        './adapters/special': './dist/adapters/one-off.js',
        './package.json': './package.json',
      },
    },
    'p/built/src/index.ts': '', 'p/built/src/deep/index.ts': '', 'p/built/src/adapters/node.ts': '', 'p/built/src/adapters/one-off.ts': '', 'p/built/src/secret.ts': '',
    'p/source/package.json': { name: 'source', exports: { '.': { '@source/dev': './src/main.ts', default: './dist/main.js' } } }, 'p/source/src/main.ts': '',
    'p/flat/package.json': { name: 'flat', main: 'lib/flat.js' }, 'p/flat/flat.ts': '',
    'p/bare/package.json': { name: 'bare' }, 'p/bare/src/index.ts': '',
  });
  const at = (spec: string) => r.at('p/app/main.ts', spec);
  assert.equal(at('built'), 'p/built/src/index.ts');
  assert.equal(at('built/deep'), 'p/built/src/deep/index.ts');
  assert.equal(at('built/adapters/node'), 'p/built/src/adapters/node.ts');
  assert.equal(at('built/adapters/special'), 'p/built/src/adapters/one-off.ts', 'an exact entry before a pattern');
  assert.equal(at('built/secret'), null, 'not exported');
  assert.equal(at('source'), 'p/source/src/main.ts');
  assert.equal(at('flat'), 'p/flat/flat.ts');
  assert.equal(at('bare'), 'p/bare/src/index.ts');
});

test('modules: #names of the package they are written in', () => {
  const r = resolver({
    'package.json': { imports: { '#x': './wrong.ts' } }, 'wrong.ts': '',
    'p/package.json': { imports: { '#x': './src/x.ts', '#lib/*': './src/lib/*.ts' } }, 'p/src/x.ts': '', 'p/src/lib/y.ts': '',
  });
  assert.equal(r.at('p/src/main.ts', '#x'), 'p/src/x.ts');
  assert.equal(r.at('p/src/main.ts', '#lib/y'), 'p/src/lib/y.ts');
});

test('modules: a tsconfig extended from a package of the workspace', () => {
  const r = resolver({
    'package.json': { workspaces: ['*'] },
    'tsconfigs/package.json': { name: '@acme/tsconfig' },
    'tsconfigs/base.json': { compilerOptions: { paths: { '@/*': ['${configDir}/src/*'] } } },
    'app/tsconfig.json': { extends: '@acme/tsconfig/base.json' }, 'app/src/x.ts': '',
  });
  assert.equal(r.at('app/main.ts', '@/x'), 'app/src/x.ts');
});

test('modules: a damaged config or package.json is passed over', () => {
  const r = resolver({ 'tsconfig.json': '{ nope', 'package.json': '{ nope', 'pnpm-workspace.yaml': 'packages: [', 'a.ts': '' });
  assert.equal(r.at('b.ts', './a'), 'a.ts');
  assert.equal(r.at('b.ts', 'x'), null);
  const loop = resolver({ 'tsconfig.json': { extends: './other.json' }, 'other.json': { extends: './tsconfig.json', compilerOptions: { baseUrl: '.' } }, 'a.ts': '' });
  assert.equal(loop.at('b.ts', './a'), 'a.ts');
  assert.equal(loop.at('b.ts', 'zzz'), null);
});
