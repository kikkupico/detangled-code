// How a TypeScript or JavaScript import specifier names a file of the repository. Tried in
// turn: a relative path; `paths` and `baseUrl` of the tsconfig nearest the importing file,
// then of those above it; a `#name` of its package.json; a package of its workspace, or its
// own package by name. Anything else is an installed package, and is not followed.
import ts from 'typescript';
import { posix } from 'node:path';
import type { ModuleResolver, ResolveContext } from './index.js';

const { dirname, join, normalize } = posix;

const EXTS = ['.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

interface PathAlias {
  prefix: string;
  suffix: string;
  wildcard: boolean;
  targets: string[];
}

interface Config { aliases: PathAlias[]; baseUrl: string | null }

/** The fields read from a package.json. */
interface Manifest {
  name?: unknown;
  workspaces?: unknown;
  exports?: unknown;
  imports?: unknown;
  source?: unknown;
  types?: unknown;
  typings?: unknown;
  module?: unknown;
  main?: unknown;
}

/** `dir`, and every directory above it up to the root of the repository. */
function* upFrom(dir: string): Generator<string> {
  for (let d = dir; ; d = dirname(d)) {
    yield d;
    if (d === '.' || d === '/') return;
  }
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

/** The workspace globs of a pnpm-workspace.yaml: the list under `packages:`, the only part
 *  of the file that matters here, so it is read without a YAML parser. */
function pnpmPackages(text: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of text.split('\n')) {
    if (/^packages\s*:/.test(line)) { inside = true; continue; }
    if (!inside || !line.trim() || /^\s*#/.test(line)) continue;
    const item = /^\s*-\s*(?:"([^"]*)"|'([^']*)'|([^#]*?))\s*(?:#.*)?$/.exec(line);
    if (!item) break; // the next key
    out.push(item[1] ?? item[2] ?? item[3]);
  }
  return out;
}

function globToRegExp(glob: string): RegExp {
  const g = glob.replace(/^\.\//, '').replace(/\/+$/, '');
  const body = g.split('/').map((s) => (s === '**' ? '**' : s.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]'))).join('/');
  return new RegExp(`^${body.replace(/\*\*\//g, '(?:.*/)?').replace(/\/\*\*$/, '(?:/.*)?').replace(/^\*\*$/, '.*')}$`);
}

/** Every file a package.json entry can lead to: its conditions flattened, in order. Which
 *  condition holds does not matter, since only a file that is in the repository is taken. */
function targetsOf(entry: unknown): string[] {
  if (typeof entry === 'string') return [entry];
  if (Array.isArray(entry)) return entry.flatMap(targetsOf);
  if (entry && typeof entry === 'object') return Object.values(entry).flatMap(targetsOf);
  return [];
}

/** The entry of an `exports` or `imports` map for `key`, with `*` filled in. */
function mapped(map: Record<string, unknown>, key: string): string[] {
  if (key in map) return targetsOf(map[key]);
  let best: string | null = null;
  for (const k of Object.keys(map)) {
    const star = k.indexOf('*');
    if (star < 0 || key.length < k.length || !key.startsWith(k.slice(0, star)) || !key.endsWith(k.slice(star + 1))) continue;
    if (best === null || star > best.indexOf('*')) best = k;
  }
  if (best === null) return [];
  const star = best.indexOf('*');
  const mid = key.slice(star, key.length - (best.length - star - 1));
  return targetsOf(map[best]).map((t) => t.replaceAll('*', mid));
}

/** Directories a build writes to, and the kinds of build they are split into. */
const BUILT = /^(?:dist|build|lib|out|output|esm|cjs|es|types|typings)\/(?:(?:esm|cjs|es|types|typings|src|node|browser)\/)*/;
const BUILT_EXT = /(?:\.d)?\.[cm]?[jt]sx?$/;

export function moduleResolver(ctx: ResolveContext): ModuleResolver {
  const probe = (base: string): string | null => {
    base = normalize(base);
    const candidates = [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => join(base, `index${e}`))];
    // ESM style: './a.js' written for './a.ts'
    const m = /\.(m|c)?jsx?$/.exec(base);
    if (m) {
      const stem = base.slice(0, -m[0].length);
      candidates.push(...['.ts', '.tsx', '.mts', '.cts', '.d.ts'].map((e) => stem + e));
    }
    return candidates.find((c) => ctx.has(c)) ?? null;
  };
  const first = <T>(of: Iterable<T>, fn: (x: T) => string | null): string | null => {
    for (const x of of) { const hit = fn(x); if (hit) return hit; }
    return null;
  };
  const cached = <T>(fn: (key: string) => T): ((key: string) => T) => {
    const memo = new Map<string, T>();
    return (key) => {
      if (!memo.has(key)) memo.set(key, fn(key));
      return memo.get(key)!;
    };
  };

  // --- package.json and workspaces

  const manifest = cached((dir): Manifest | null => {
    const path = join(dir, 'package.json');
    const text = ctx.has(path) ? ctx.read(path) : null;
    if (!text) return null;
    try {
      const m = JSON.parse(text) as unknown;
      return m && typeof m === 'object' ? m as Manifest : null;
    } catch { return null; }
  });

  /** package name -> its directory, for the workspace rooted at `root`; null for a name
   *  that two of its packages share. */
  const members = cached((root): Map<string, string | null> => {
    const ws = manifest(root)?.workspaces;
    const pnpm = join(root, 'pnpm-workspace.yaml');
    const globs = [
      ...strings(ws), ...strings((ws as { packages?: unknown } | undefined)?.packages),
      ...(ctx.has(pnpm) ? pnpmPackages(ctx.read(pnpm) ?? '') : []),
    ];
    const yes = globs.filter((g) => !g.startsWith('!')).map(globToRegExp);
    const no = globs.filter((g) => g.startsWith('!')).map((g) => globToRegExp(g.slice(1)));
    const out = new Map<string, string | null>();
    for (const path of manifests()) {
      const dir = dirname(path);
      const rel = root === '.' ? dir : dir === root ? '.' : dir.startsWith(`${root}/`) ? dir.slice(root.length + 1) : null;
      if (rel === null || (rel !== '.' && (!yes.some((r) => r.test(rel)) || no.some((r) => r.test(rel))))) continue;
      const name = manifest(dir)?.name;
      if (typeof name === 'string') out.set(name, out.has(name) ? null : dir);
    }
    return out;
  });
  let manifestPaths: string[] | null = null;
  const manifests = () => manifestPaths ??= [...ctx.files()].filter((p) => /(?:^|\/)package\.json$/.test(p) && !/(?:^|\/)node_modules\//.test(p));

  const workspaceOf = cached((dir): string | null => {
    for (const d of upFrom(dir)) if (ctx.has(join(d, 'pnpm-workspace.yaml')) || manifest(d)?.workspaces) return d;
    return null;
  });
  const packageOf = cached((dir): string | null => {
    for (const d of upFrom(dir)) if (manifest(d)) return d;
    return null;
  });
  const packageDir = (dir: string, name: string): string | null => {
    const own = packageOf(dir);
    if (own !== null && manifest(own)!.name === name) return own;
    const ws = workspaceOf(dir);
    return ws === null ? null : members(ws).get(name) ?? null;
  };

  /**
   * A file of a package that its package.json names. What it names is often a build's
   * output, which is not in the repository; the source is then looked for where the usual
   * layouts keep it, `dist/esm/a/b.js` standing for `src/a/b` or `a/b`.
   */
  const inPackage = (dir: string, targets: string[]): string | null =>
    first(targets, (t) => probe(join(dir, t)))
    ?? first(targets, (t) => {
      const path = t.replace(/^\.\//, '');
      if (!BUILT.test(path)) return null;
      const stem = path.replace(BUILT, '').replace(BUILT_EXT, '');
      return first([`src/${stem}`, stem], (s) => probe(join(dir, s)));
    });

  const fromPackage = (dir: string, sub: string): string | null => {
    const m = manifest(dir)!;
    if (m.exports !== undefined && m.exports !== null) {
      const map = m.exports as Record<string, unknown>;
      const bySubpath = typeof map === 'object' && !Array.isArray(map) && Object.keys(map).some((k) => k.startsWith('.'));
      const targets = bySubpath ? mapped(map, sub ? `./${sub}` : '.') : sub ? [] : targetsOf(map);
      return inPackage(dir, targets) ?? (sub || !targets.length ? null : probe(join(dir, 'src')));
    }
    if (sub) return probe(join(dir, sub)) ?? inPackage(dir, [`dist/${sub}`]);
    return inPackage(dir, targetsOf([m.source, m.types, m.typings, m.module, m.main])) ?? probe(join(dir, 'src')) ?? probe(dir);
  };

  // --- tsconfig.json

  // TypeScript reads the configs itself, so `extends` means what it says: which of two
  // `paths` wins, and which directory each is relative to. The repository is mounted at
  // /repo, where a config extended from a workspace package is found as if installed.
  const MOUNT = '/repo';
  const unmount = (p: string): string | null => {
    const nm = /^(.*?)\/node_modules\/((?:@[^/]+\/)?[^/]+)(\/.*)?$/.exec(p);
    if (nm) {
      const at = nm[1] === MOUNT ? '.' : nm[1].slice(MOUNT.length + 1);
      const dir = nm[1].startsWith(MOUNT) ? packageDir(at, nm[2]) : null;
      return dir === null ? null : normalize(join(dir, nm[3] ?? ''));
    }
    return p.startsWith(`${MOUNT}/`) ? p.slice(MOUNT.length + 1) : null;
  };
  const host: ts.ParseConfigHost = {
    useCaseSensitiveFileNames: true,
    readDirectory: () => [],
    fileExists: (p) => { const f = unmount(p); return f !== null && ctx.has(f); },
    readFile: (p) => { const f = unmount(p); return f !== null && ctx.has(f) ? ctx.read(f) ?? undefined : undefined; },
  };

  const config = cached((path): { config: Config; references: string[] } => {
    const file = `${MOUNT}/${path}`;
    const { config: raw } = ts.readConfigFile(file, host.readFile);
    const { options } = ts.parseJsonConfigFileContent(raw ?? {}, host, dirname(file), undefined, file);
    const relative = (p: string) => posix.relative(MOUNT, p) || '.';
    const base = typeof options.baseUrl === 'string' ? relative(options.baseUrl) : null;
    const root = base ?? relative(typeof options.pathsBasePath === 'string' ? options.pathsBasePath : dirname(file));
    const aliases = Object.entries(options.paths ?? {}).map(([key, targets]): PathAlias => {
      const star = key.indexOf('*');
      return {
        prefix: star < 0 ? key : key.slice(0, star),
        suffix: star < 0 ? '' : key.slice(star + 1),
        wildcard: star >= 0,
        targets: strings(targets).map((t) => (t.startsWith(`${MOUNT}/`) ? relative(t) : join(root, t))),
      };
    });
    const references = Array.isArray(raw?.references) ? (raw.references as { path?: unknown }[]).map((r) => r?.path) : [];
    return { config: { aliases, baseUrl: base }, references: strings(references) };
  });

  /** The configs of one directory: its tsconfig.json or jsconfig.json, and the ones beside
   *  it that it only points to (Vite's templates keep `paths` in tsconfig.app.json). */
  const configsIn = cached((dir): Config[] => {
    const path = ['tsconfig.json', 'jsconfig.json'].map((n) => join(dir, n)).find((p) => ctx.has(p));
    if (!path) return [];
    const own = config(path);
    const beside = own.references.map((r) => normalize(join(dir, r))).filter((p) => dirname(p) === dir && p !== path && ctx.has(p));
    return [own.config, ...beside.map((p) => config(p).config)];
  });
  const configsFor = cached((dir): Config[] => [...upFrom(dir)].flatMap(configsIn));

  const throughConfig = (c: Config, spec: string): string | null =>
    first(c.aliases, (a) => {
      const fits = a.wildcard
        ? spec.length >= a.prefix.length + a.suffix.length && spec.startsWith(a.prefix) && spec.endsWith(a.suffix)
        : spec === a.prefix;
      if (!fits) return null;
      const mid = a.wildcard ? spec.slice(a.prefix.length, spec.length - a.suffix.length) : '';
      return first(a.targets, (t) => probe(t.replace('*', mid)));
    }) ?? (c.baseUrl === null ? null : probe(join(c.baseUrl, spec)));

  const resolve = (dir: string, spec: string): string | null => {
    if (spec.startsWith('.')) return probe(join(dir, spec));
    const hit = first(configsFor(dir), (c) => throughConfig(c, spec));
    if (hit) return hit;
    if (spec.startsWith('#')) {
      const own = packageOf(dir);
      const imports = own === null ? null : manifest(own)!.imports;
      return imports && typeof imports === 'object' ? inPackage(own!, mapped(imports as Record<string, unknown>, spec)) : null;
    }
    const m = /^((?:@[^/]+\/)?[^/:]+)(?:\/(.+))?$/.exec(spec);
    const pkg = m && packageDir(dir, m[1]);
    return pkg ? fromPackage(pkg, m[2] ?? '') : null;
  };
  const memo = new Map<string, string | null>();
  return {
    resolveModule(from, spec) {
      const dir = dirname(from);
      const key = `${dir}\0${spec}`;
      if (!memo.has(key)) memo.set(key, resolve(dir, spec));
      return memo.get(key)!;
    },
  };
}
