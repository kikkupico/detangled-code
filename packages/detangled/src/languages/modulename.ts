// Languages whose modules are named, not located: an import says `Data.Foo`, and the file is
// whichever one has that name, wherever its source root is.
import type { ModuleResolver, ResolveContext } from './index.js';

export function byModuleName(ctx: ResolveContext, nameOf: (path: string) => string | null): ModuleResolver {
  let index: Map<string, string[]> | null = null;
  const build = () => {
    const m = new Map<string, string[]>();
    for (const f of ctx.files()) {
      // Any end of the path may be the module: `Cabal/src/Data/Foo.hs`, `Setup/Data/Foo.hs`.
      let name = nameOf(f);
      while (name) {
        const list = m.get(name);
        if (list) list.push(f); else m.set(name, [f]);
        const dot = name.indexOf('.');
        name = dot < 0 ? null : name.slice(dot + 1);
      }
    }
    return m;
  };
  const shared = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
  return {
    resolveModule(from, spec) {
      const hits = (index ??= build()).get(spec) ?? [];
      // The shortest path is the one the whole name was meant for; then the nearest package.
      const exact = hits.filter((h) => nameOf(h) === spec);
      return (exact.length ? exact : hits).slice().sort((a, b) => shared(b, from) - shared(a, from) || a.length - b.length)[0] ?? null;
    },
  };
}
