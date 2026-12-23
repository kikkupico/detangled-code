// What uses a change from outside the diff: the unchanged code of the repository that refers
// to a changed declaration. Found the way the graph's own links are, so it is as syntactic,
// and "none found" is not "none".
import { languageOf } from './languages/index.js';
import type { ChangeNode } from './graph.js';
import type { RefKind } from './symbols.js';

export interface OutsideUse {
  path: string;
  line: number;
  /** The declaration the use is in; none for code at the top of a file. */
  within?: string;
  kind: RefKind;
  /** `use` does something with what changed. `type` names a changed type, or uses a part of
   *  it that did not change. Naming the class of a changed member is neither. */
  as: 'use' | 'type' | 'test';
  /** The line itself, trimmed. */
  code: string;
}

export interface Outside {
  /** By the changed declaration used. One with no entry was looked for and not found. */
  uses: Map<string, OutsideUse[]>;
  /** Too many files name what changed: only some were read. */
  capped: boolean;
}

/** Words that a file using a declaration holds, all of them. With `scope`, where files of one
 *  folder share their names, a file elsewhere imports that folder. */
export interface WordSet { words: string[]; scope?: string }

/** Finds the files that hold any one of these sets, `limit` of them at most. */
export type FindFiles = (sets: WordSet[], limit?: number) => { paths: string[]; capped: boolean };

/** Whether anything outside could use a change, so that finding nothing says something. */
export const canBeUsed = (n: ChangeNode): boolean => n.code && !n.test && !['module', 'file', 'block', 'table', 'instance'].includes(n.kind);

/** The words a file must hold to use a declaration, as sets of which one is enough: its
 *  name, and for a member its type's too. The type comes first. */
export function wordsFor(n: ChangeNode, isDefault: boolean): WordSet[] {
  const own = n.symbol.split('.').slice(-2).filter((w) => w !== 'constructor' && w !== '__init__');
  const sets = n.kind === 'default' ? [] : [own];
  if (isDefault || n.kind === 'default') {
    // A default export is imported under any name, but from this file.
    const parts = n.file.replace(/\.\w+$/, '').split('/');
    sets.push([parts.at(-1) === 'index' ? parts.at(-2) ?? 'index' : parts.at(-1)!]);
  }
  const scope = languageOf(n.file)?.scope?.(n.file);
  return sets.filter((set) => set.length && set.every((w) => /^#?[\w$'-]{2,}$/.test(w))).map((words) => ({ words, scope }));
}
