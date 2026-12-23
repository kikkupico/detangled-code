// The languages detangled reads. Each one turns a file's text into a FileInfo and says how
// its import specifiers name files; everything after that (the graph, its order, the
// renderings) is shared.
import type { FileInfo } from '../symbols.js';
import { clojure } from './clojure.js';
import { go } from './go.js';
import { haskell } from './haskell.js';
import { java } from './java.js';
import { migration } from './migration.js';
import { python } from './python.js';
import { rust } from './rust.js';
import { typescript } from './typescript.js';

/** One side of the diff, as a module resolver sees it. */
export interface ResolveContext {
  has(path: string): boolean;
  files(): Iterable<string>;
  read(path: string): string | null;
}

export interface ModuleResolver {
  /** The repo path an import specifier written in `from` names, or null (a package, say). */
  resolveModule(from: string, spec: string): string | null;
  /**
   * For languages where `from <spec> import <name>` may name a module rather than something
   * the module declares (Python's `from . import utils`): that module's path, or null.
   */
  submodule?(from: string, spec: string, name: string): string | null;
}

export interface Language {
  name: string;
  /** The files it reads */
  ext: RegExp;
  /** Gets what `analyze` needs and the package doesn't hold (a grammar, say). Called before
   *  a diff with such files is read; does nothing once it has worked. */
  prepare?(): Promise<void>;
  /** `refs` false leaves `refsByLine` empty: enough for a file that is only looked through
   *  for a declaration, and about half the work. */
  analyze(path: string, text: string, refs: boolean): FileInfo;
  /** Made once per side of the diff, so it can read that side's config. */
  moduleResolver(ctx: ResolveContext): ModuleResolver;
  /** For languages whose files share their names without importing them (a Go package is a
   *  directory): what the files that do have in common. Otherwise a file's names are its own. */
  scope?(path: string): string;
  /** Types are written inside types, and members looked up through what a type extends
   *  (`FileInfo.supers`). */
  nests?: boolean;
  /** A line that is only a comment */
  comment: RegExp;
  /** Test files by name, beyond the shared test directories */
  testFile: RegExp;
  /** Files of declarations only, reviewed with types */
  typeFile?: RegExp;
}

export const LANGUAGES: Language[] = [typescript, python, go, rust, java, haskell, clojure, migration];

/** Languages whose `prepare` failed: their files are listed like any other text. */
const unavailable = new Set<Language>();
const preparing = new Map<Language, Promise<void>>();

export function languageOf(path: string): Language | null {
  return LANGUAGES.find((l) => l.ext.test(path) && !unavailable.has(l)) ?? null;
}

/** Readies the languages of these files. Returns the names of those that could not be. */
export async function prepareLanguages(paths: string[], languages = LANGUAGES): Promise<string[]> {
  const needed = languages.filter((l) => l.prepare && paths.some((p) => l.ext.test(p)));
  const failed = await Promise.all(needed.map(async (l) => {
    // Two pull requests opened together share one download; a failed one is tried again.
    let p = preparing.get(l);
    if (!p) preparing.set(l, p = l.prepare!().finally(() => preparing.delete(l)));
    try {
      await p;
      unavailable.delete(l);
      return [];
    } catch (e) {
      unavailable.add(l);
      const why = e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e);
      process.stderr.write(`detangled: ${l.name} files are listed without their dependencies: ${why}\n`);
      return [l.name];
    }
  }));
  return failed.flat();
}
