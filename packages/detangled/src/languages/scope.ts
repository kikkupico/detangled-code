// Names bound inside a file's functions and blocks, which hide the top-level ones a
// reference would otherwise be taken for.
import type { Binding } from '../symbols.js';

/** Whether a name stands for a value, a type, or may be either. */
export const VALUE = 1, TYPE = 2, ANY = 3;

/** What one scope binds: the spaces each name is bound in, and where a local import takes
 *  it from. */
export class Scope {
  private names = new Map<string, { space: number; from?: Binding }>();

  constructor(readonly up: Scope | null) {}

  bind(name: string, space = ANY, from?: Binding): void {
    const had = this.names.get(name);
    this.names.set(name, { space: space | (had?.space ?? 0), from: from ?? had?.from });
  }

  get empty(): boolean { return this.names.size === 0; }

  own(name: string): { space: number; from?: Binding } | undefined { return this.names.get(name); }
}

/** The innermost binding of `name` inside the file's top level, or null when there is none
 *  and the name is the file's own. */
export function lookUp(scope: Scope | null, name: string, space = ANY): { from?: Binding } | null {
  for (let s = scope; s; s = s.up) {
    const b = s.own(name);
    if (b && b.space & space) return b;
  }
  return null;
}
