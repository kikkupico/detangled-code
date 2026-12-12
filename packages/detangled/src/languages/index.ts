// The languages detangled reads. Each one turns a file's text into a FileInfo and says how
// its import specifiers name files; everything after that (the graph, its order, the
// renderings) is shared.
import type { FileInfo } from '../symbols.js';
import { python } from './python.js';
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
  /** `refs` false leaves `refsByLine` empty: enough for a file that is only looked through
   *  for a declaration, and about half the work. */
  analyze(path: string, text: string, refs: boolean): FileInfo;
  /** Made once per side of the diff, so it can read that side's config. */
  moduleResolver(ctx: ResolveContext): ModuleResolver;
  /** A line that is only a comment */
  comment: RegExp;
  /** Test files by name, beyond the shared test directories */
  testFile: RegExp;
  /** Files of declarations only, reviewed with types */
  typeFile?: RegExp;
}

export const LANGUAGES: Language[] = [typescript, python];

export function languageOf(path: string): Language | null {
  return LANGUAGES.find((l) => l.ext.test(path)) ?? null;
}
