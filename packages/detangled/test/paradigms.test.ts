// Haskell and Clojure: which changes link to which, over a small repo of each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { analyzeRange } from '../src/analyze.js';
import { Repo, resolveRange } from '../src/git.js';
import { prepareLanguages } from '../src/languages/index.js';

/** Adds `files` in one commit: each change, as `kind name <- kind-of-use name, …`. */
async function links(files: Record<string, string>): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), 'detangled-'));
  try {
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), text); }
    git('add', '.');
    git('commit', '-qm', 'head');
    const repo = Repo.open(dir);
    const a = await analyzeRange(repo, resolveRange(repo, 'HEAD~1..HEAD', false));
    const by = new Map(a.nodes.map((n) => [n.id, n]));
    return a.nodes.filter((n) => n.kind !== 'module')
      .map((n) => `${n.kind} ${n.symbol} <- ${[...n.kinds].map(([id, k]) => `${[...k].sort().join('+')} ${by.get(id)!.symbol}`).sort().join(', ')}`.trim()).sort();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('Haskell: open, qualified and hiding imports, constructors, methods, instances', async (t) => {
  // The real download, so the pinned address and checksum are tested too.
  if ((await prepareLanguages(['a.hs'])).length && !process.env.CI) return t.skip('no network for the grammar');
  assert.deepEqual(await links({
    'lib/src/Data/Shape.hs': 'module Data.Shape where\n\ndata Shape = Circle Int | Square { side :: Int }\n\nclass Area a where\n  area :: a -> Int\n\ninstance Area Shape where\n  area (Circle r) = scale r\n  area s = side s\n\nscale :: Int -> Int\nscale 0 = 0\nscale n = n * 3\n\n(<+>) :: Int -> Int -> Int\na <+> b = a + b\n',
    'app/Main.hs': 'module Main where\n\nimport Data.Shape\nimport qualified Data.Shape as S\n\ntotal :: [Shape] -> Int\ntotal xs = sum (map area xs) <+> 1\n\none = S.scale 1\n\nlocal scale = scale 2\n\nmain = do\n  scale <- read . total $ []\n  print scale\n',
    'app/Other.hs': 'module Other where\n\nimport Data.Shape hiding (scale)\n\nmine = scale 1\n',
  }), [
    'function <+> <-', 'function local <-', 'function scale <-',
    'function total <- calls <+>, uses Area, uses-type Shape',
    'instance Area Shape <- calls scale, calls+uses+uses-type Shape, extends Area',
    'interface Area <-', 'type Shape <-',
    'variable main <- calls total', 'variable mine <-', 'variable one <- calls scale',
  ]);
});

test('Clojure: aliases, refers, locals, macros, multimethods, specs and tests', async () => {
  assert.deepEqual(await links({
    'src/my_app/core.clj': '(ns my-app.core)\n\n(defmacro with-log [& body] `(do ~@body))\n\n(defn scale [n] (* n 3))\n\n(defmulti area :shape)\n\n(defmethod area :circle [{:keys [r]}] (scale r))\n\n(defrecord Box [w])\n\n(s/def ::size int?)\n',
    'src/my_app/ui.cljs': '(ns my-app.ui\n  (:require [my-app.core :as core :refer [scale]]))\n\n(defn total [xs]\n  (core/with-log (map core/area xs)))\n\n(defn local [scale] (scale 1))\n\n(defn shadow [] (let [{:keys [scale]} {}] scale))\n\n(defn uses-it [] (scale 2)) ; (total)\n\n(defn box [] (core/->Box "(scale 1)"))\n\n(s/def ::pair (s/tuple ::core/size))\n',
    'test/my_app/core_test.clj': "(ns my-app.core-test\n  (:require [my-app.core :as sut]))\n\n(deftest scales\n  (is (= 3 (sut/scale 1))))\n",
  }), [
    'block scales <- calls scale', 'class Box <-', 'function area <-',
    'function box <- calls Box', 'function local <-', 'function scale <-', 'function shadow <-',
    'function total <- calls with-log, uses area', 'function uses-it <- calls scale',
    'instance area :circle <- calls scale, extends area',
    'macro with-log <-', 'variable ::pair <- uses ::size', 'variable ::size <-',
  ]);
});

test('Go: a package over several files, methods, fields, interfaces, enums and shadowing', async () => {
  assert.deepEqual(await links({
    'go.mod': 'module example.com/app\n\ngo 1.24\n',
    'store/store.go': 'package store\n\n// Store keeps items.\ntype Store struct {\n\tsize int\n\tlog  Logger\n}\n\ntype Logger interface {\n\tLog(s string)\n}\n\nvar _ Getter = (*Store)(nil)\n',
    'store/get.go': 'package store\n\ntype Getter interface{ Get(k string) int }\n\nfunc (s *Store) Get(k string) int {\n\ts.log.Log(k)\n\treturn s.load(k) + int(Small)\n}\n\nfunc (s *Store) load(k string) int { return helper(k) }\n\nfunc New() *Store { return &Store{} }\n\nfunc apart(helper int) int { return helper }\n',
    'store/kind.go': 'package store\n\ntype Kind int\n\nconst (\n\tLarge Kind = iota\n\tSmall\n)\n',
    'store/helper_linux.go': 'package store\n\nfunc helper(k string) int { return 1 }\n',
    'store/helper_windows.go': 'package store\n\nfunc helper(k string) int { return 2 }\n',
    'cmd/main.go': 'package main\n\nimport st "example.com/app/store"\n\nfunc main() {\n\ts := st.New()\n\tvar t *st.Store = s\n\tt.Get("a")\n}\n\nfunc other() { New := 1; _ = New }\n\nfunc _() {}\n',
    'store/store_test.go': 'package store\n\nfunc TestGet(t *testing.T) {\n\ts := &Store{}\n\ts.Get("a")\n}\n',
  }), [
    'enum Large <- uses-type Kind', 'file (file) <-',
    'function New <- uses-type Store',
    'function TestGet <- calls Store.Get, uses-type Store',
    'function _ <-', 'function apart <-', 'function helper <-', 'function helper <-',
    'function main <- calls New, calls Store.Get, uses-type Store',
    'function other <-',
    'instance Store is Getter <- extends Getter, uses Store',
    'interface Getter <-', 'interface Logger <-',
    // `s.log.Log` is not followed: what `log` is, another file says.
    'method Store.Get <- calls Store.load, uses Large, uses+uses-type Store',
    'method Store.load <- calls helper, calls helper, uses-type Store',
    'type Kind <-', 'type Store <- uses-type Logger',
  ]);
});
