import type { FileInfo } from './symbols.js';
import { languageOf, type Language, type ModuleResolver, type ResolveContext } from './languages/index.js';

/**
 * Resolves import specifiers to repo paths and follows re-exports, for one side of the diff
 * (base revision or head/working tree). How a specifier names a file is up to the language
 * of the file that writes it.
 */
export class Resolver {
  private files: Set<string>;
  private infos = new Map<string, FileInfo | null>();
  private resolvers = new Map<Language, ModuleResolver>();
  private ctx: ResolveContext;

  constructor(files: Iterable<string>, private read: (path: string) => string | null) {
    this.files = new Set(files);
    this.ctx = { has: (p) => this.files.has(p), read };
  }

  private modules(path: string): ModuleResolver | null {
    const lang = languageOf(path);
    if (!lang) return null;
    let r = this.resolvers.get(lang);
    if (!r) this.resolvers.set(lang, r = lang.moduleResolver(this.ctx));
    return r;
  }

  info(path: string): FileInfo | null {
    if (!this.infos.has(path)) {
      const lang = languageOf(path);
      const text = lang ? this.read(path) : null;
      this.infos.set(path, text === null ? null : lang!.analyze(path, text));
    }
    return this.infos.get(path)!;
  }

  /** Lets the caller share an already-parsed file. */
  seed(path: string, info: FileInfo): void {
    this.infos.set(path, info);
  }

  resolveModule(from: string, spec: string): string | null {
    return this.modules(from)?.resolveModule(from, spec) ?? null;
  }

  /** `from <spec> import <name>` where the name is itself a module, in languages that allow it. */
  submodule(from: string, spec: string, name: string): string | null {
    return this.modules(from)?.submodule?.(from, spec, name) ?? null;
  }

  /** Where an exported name of a module is actually declared. */
  resolveExport(file: string, name: string, depth = 0): { file: string; name: string } | null {
    if (depth > 8) return null;
    const info = this.info(file);
    if (!info) return null;
    if (name === 'default' && info.defaultName) return { file, name: info.defaultName };
    if (info.topNames.has(name)) return { file, name };
    const re = info.reexports.get(name);
    if (re && 'local' in re) {
      const b = info.imports.get(re.local);
      if (b) return this.follow(file, b.spec, b.imported, depth);
      return { file, name: re.local };
    }
    if (re) return re.imported === '*' ? null : this.follow(file, re.spec, re.imported, depth);
    for (const spec of info.starExports) {
      const hit = this.follow(file, spec, name, depth);
      if (hit) return hit;
    }
    return null;
  }

  private follow(from: string, spec: string, name: string, depth: number) {
    const mod = this.resolveModule(from, spec);
    return mod ? this.resolveExport(mod, name, depth + 1) : null;
  }
}
