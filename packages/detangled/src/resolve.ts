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
  private withRefs = new Set<string>();
  private resolvers = new Map<Language, ModuleResolver>();
  private ctx: ResolveContext;

  /** `parsed` is shared with the other side of the diff, where most files are the same:
   *  `key` names a file's content, and a file both sides have is parsed once. */
  constructor(
    files: Iterable<string>,
    private read: (path: string) => string | null,
    private shared?: { key(path: string): string | null; parsed: Map<string, FileInfo | null> },
  ) {
    this.files = new Set(files);
    this.ctx = { has: (p) => this.files.has(p), files: () => this.files, read };
  }

  private modules(path: string): ModuleResolver | null {
    const lang = languageOf(path);
    if (!lang) return null;
    let r = this.resolvers.get(lang);
    if (!r) this.resolvers.set(lang, r = lang.moduleResolver(this.ctx));
    return r;
  }

  /** A changed file, with its references: what the graph's edges are read from. */
  changed(path: string): FileInfo | null {
    if (!this.withRefs.has(path)) {
      this.infos.set(path, this.parse(path, true));
      this.withRefs.add(path);
    }
    return this.infos.get(path)!;
  }

  /** Any other file: what it declares, imports and exports. */
  info(path: string): FileInfo | null {
    if (!this.infos.has(path)) this.infos.set(path, this.parse(path, false));
    return this.infos.get(path)!;
  }

  private parse(path: string, refs: boolean): FileInfo | null {
    const lang = languageOf(path);
    if (!lang) return null;
    const content = this.shared?.key(path);
    const key = content && `${content}:${refs}`;
    const known = key ? this.shared!.parsed.get(key) : undefined;
    if (known !== undefined) return known;
    const text = this.read(path);
    const info = text === null ? null : lang.analyze(path, text, refs);
    if (key) this.shared!.parsed.set(key, info);
    return info;
  }

  resolveModule(from: string, spec: string): string | null {
    return this.modules(from)?.resolveModule(from, spec) ?? null;
  }

  /** `from <spec> import <name>` where the name is itself a module, in languages that allow it. */
  submodule(from: string, spec: string, name: string): string | null {
    return this.modules(from)?.submodule?.(from, spec, name) ?? null;
  }

  /** Whether a file, or any that shares its names, still declares this. */
  declares(file: string, name: string): boolean {
    const lang = languageOf(file);
    const scope = lang?.scope?.(file);
    const paths = scope === undefined ? [file] : [...this.files].filter((p) => languageOf(p) === lang && lang!.scope!(p) === scope);
    return paths.some((p) => this.info(p)?.decls.some((d) => d.name === name));
  }

  private exports = new Map<string, { file: string; name: string } | null>();

  /** Where an exported name of a module is actually declared. */
  resolveExport(file: string, name: string): { file: string; name: string } | null {
    // Any file of the scope stands for all of it.
    if (languageOf(file)?.scope) return { file, name };
    const key = `${file}\0${name}`;
    if (!this.exports.has(key)) this.exports.set(key, this.findExport(file, name, new Set()));
    return this.exports.get(key)!;
  }

  /** `seen` is what this search has looked at: modules may re-export each other in circles. */
  private findExport(file: string, name: string, seen: Set<string>): { file: string; name: string } | null {
    const key = `${file}\0${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const info = this.info(file);
    if (!info) return null;
    if (name === 'default' && info.defaultName) return { file, name: info.defaultName };
    if (info.topNames.has(name)) return { file, name };
    const re = info.reexports.get(name);
    if (re && 'local' in re) {
      const b = info.imports.get(re.local);
      if (b) return this.follow(file, b.spec, b.imported, seen);
      return { file, name: re.local };
    }
    if (re) return re.imported === '*' ? null : this.follow(file, re.spec, re.imported, seen);
    for (const spec of info.starExports) {
      const hit = this.follow(file, spec, name, seen);
      if (hit) return hit;
    }
    return null;
  }

  private follow(from: string, spec: string, name: string, seen: Set<string>) {
    const mod = this.resolveModule(from, spec);
    return mod ? this.findExport(mod, name, seen) : null;
  }
}
