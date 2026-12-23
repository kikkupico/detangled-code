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

/** Commits `files` over `before`: each change, as `kind name <- kind-of-use name, …`. */
async function links(files: Record<string, string>, before: Record<string, string> = {}): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), 'detangled-'));
  try {
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    for (const [name, state] of [['base', before], ['head', files]] as const) {
      for (const [p, text] of Object.entries(state)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), text); }
      git('add', '.');
      git('commit', '-q', '--allow-empty', '-m', name);
    }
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

test('Rust: methods in another file, trait impls, modules, crates, macros and inline tests', async (t) => {
  if ((await prepareLanguages(['a.rs'])).length && !process.env.CI) return t.skip('no network for the grammar');
  assert.deepEqual(await links({
    'Cargo.toml': '[workspace]\nmembers = ["core", "app"]\n',
    'core/Cargo.toml': '[package]\nname = "my-core"\nversion = "0.1.0"\n',
    'core/src/lib.rs': 'pub mod store;\nmod open;\npub use store::Store;\n',
    'core/src/store/mod.rs': 'mod kind;\npub use kind::*;\n\n/// Keeps items.\n#[derive(Debug)]\npub struct Store {\n    pub size: u32,\n}\n\npub trait Load {\n    fn load(&self) -> u32;\n}\n\nimpl Load for Store {\n    fn load(&self) -> u32 { self.size }\n}\n',
    'core/src/store/kind.rs': 'pub enum Kind { Small, Large(u32) }\n',
    'core/src/open.rs': 'use crate::store::Store;\nuse super::store::{self, Load as L};\n\nimpl Store {\n    pub fn open() -> Self { Self { size: limit() } }\n\n    fn check(&self) -> bool { self.missing(); true }\n}\n\nfn limit() -> u32 { 1 }\n\nfn boxed<T: L>(x: T) -> u32 { x.load() }\n\nfn plain(limit: u32) -> store::Kind { store::Kind::Large(limit) }\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n\n    fn limit() -> u32 { 2 }\n\n    #[test]\n    fn opens() {\n        let n = Store::open().load();\n        assert_eq!(limit(), n);\n    }\n}\n',
    'app/Cargo.toml': '[package]\nname = "app"\n',
    'app/src/main.rs': 'use my_core::Store;\n\nmacro_rules! show { ($x:expr) => { println!("{}", $x) }; }\n\nfn main() {\n    let s: Store = Store::open();\n    if s.check() { show!(s.load()); }\n}\n\nfn kinds(k: my_core::store::Kind) {\n    match k { my_core::store::Kind::Small => {}, main => {} }\n}\n',
  }), [
    'enum Kind <-', 'file (file) <-', 'file (file) <-', 'file (file) <-',
    'function boxed <- calls+uses-type Load',
    'function kinds <- uses+uses-type Kind',
    'function limit <-',
    'function main <- calls Load for Store, calls Store.check, calls Store.open, calls show, uses-type Store',
    'function plain <- calls+uses-type Kind',
    'function tests.limit <-',
    'function tests.opens <- calls Load for Store, calls Store.open, calls tests.limit',
    'instance Load for Store <- extends Load, uses+uses-type Store',
    'interface Load <-', 'macro show <-',
    'method Store.check <-', 'method Store.open <- calls limit, uses-type Store',
    'type Store <-',
  ]);
});

test('Java: packages, inherited members, overrides, nested types, enums and shadowing', async () => {
  const shape = (v: number) => `package com.x.base;\n\npublic abstract class Shape {\n    protected int size = ${v};\n\n    public int area() {\n        return ${v};\n    }\n\n    protected int scale(int n) {\n        return n * ${v};\n    }\n\n    int untouched() {\n        return 0;\n    }\n}\n`;
  const box = (v: number) => `package com.x.app;\n\nimport com.x.base.*;\n\npublic class Box extends Shape {\n    private final Kind kind = Kind.BIG;\n\n    @Override public int area() { return super.area() + ${v}; }\n\n    int twice(int size) {\n        return scale(${v}) + size + untouched();\n    }\n\n    int own() {\n        return this.size + ${v} + kind.rank();\n    }\n\n    static class Part {\n        int n() { return ${v}; }\n    }\n}\n`;
  assert.deepEqual(await links({
    'base/src/main/java/com/x/base/Shape.java': shape(2),
    'app/src/main/java/com/x/app/Box.java': box(2),
    'app/src/main/java/com/x/app/Kind.java': 'package com.x.app;\n\nenum Kind {\n    BIG, SMALL;\n\n    int rank() { return 1; }\n}\n',
    'app/src/main/java/com/x/app/Main.java': 'package com.x.app;\n\nimport static com.x.app.Util.go;\n\nclass Main {\n    void run(Box b) {\n        b.scale(1);\n        go();\n        new Box.Part().n();\n        Runnable r = () -> b.untouched();\n    }\n}\n',
    'app/src/main/java/com/x/app/Util.java': 'package com.x.app;\n\nclass Util {\n    static void go() {}\n}\n',
    'app/src/test/java/com/x/app/BoxTest.java': 'package com.x.app;\n\nclass BoxTest {\n    @Test void area() { new Box().area(); }\n}\n',
  }, {
    'base/src/main/java/com/x/base/Shape.java': shape(1),
    'app/src/main/java/com/x/app/Box.java': box(1),
  }), [
    'class BoxTest <- calls Box.area, calls Box.own, calls Box.twice',
    'class Main <- calls Box.Part.n, calls Shape.scale, calls Util, uses-type Box.area, uses-type Box.own, uses-type Box.twice',
    'class Util <-', 'enum Kind <-',
    'method Box.Part.n <-',
    'method Box.area <- calls+extends Shape.area',
    'method Box.own <- calls Kind, uses Shape.size',
    'method Box.twice <- calls Shape.scale',
    'method Shape.area <-', 'method Shape.scale <-', 'property Shape.size <-',
  ]);
});

test('migrations: code links to the tables its queries name, and only those', async () => {
  assert.deepEqual(await links({
    'db/migrations/001_users/up.sql': "-- People; and more\nCREATE TABLE IF NOT EXISTS \"users\" (\n  id INT, note TEXT DEFAULT 'a;b'\n);\nCREATE INDEX users_id ON users (id);\n\nCREATE TABLE app.orders (\n  user_id INT REFERENCES users (id)\n);\nUPDATE settings SET a = 1;\n",
    'db/migrations/001_users/down.sql': 'DROP TABLE users;\n',
    'db/migrations/002_more/up.sql': 'ALTER TABLE users ADD COLUMN age INT;\n',
    'db/report.sql': 'SELECT * FROM users;\n',
    'src/a.ts': "import { x } from 'users';\nexport const get = (id: number) => db.query(`\n  SELECT *\n  FROM users u\n  JOIN app.orders o ON o.user_id = u.id`);\nexport const route = '/users';\nexport const text = 'Update users from orders';\nexport const part = ' JOIN orders o';\nexport const built = db.from('orders').select(['users']);\nexport const url = base.join('users', 'a', id) + hash.update('orders');\nexport const joined = q.innerJoin('orders', 'orders.user_id', 'x.id').join('users u on u.id = 1');\nexport const set = \"insert into settings values (1)\"; // select * from users\n",
    'src/b.py': 'from users import orders\n\ndef f():\n    """Read from users."""\n    run("delete from orders where a is distinct from users")\n',
    'src/c.go': 'package c\n\nfunc F() { q("select id from users") }\n\nfunc G() {\n\tb.Select("id").\n\t\tFrom("orders")\n}\n',
  }).then((l) => l.filter((x) => !x.startsWith('file (file)'))), [
    'function F <- uses users, uses users',
    'function G <- uses orders',
    'function f <- uses orders',
    'function get <- uses orders, uses users, uses users',
    'table orders <- uses users',
    'table settings <-',
    'table users <-',
    'table users <-',
    'table users <- uses users',
    'variable built <- uses orders', 'variable joined <- uses orders, uses users, uses users', 'variable part <- uses orders', 'variable route <-', 'variable set <-', 'variable text <-', 'variable url <-',
  ]);
});
