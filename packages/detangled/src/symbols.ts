// What every language's analyzer produces, and what the graph reads: declarations, the
// names a file imports and exports, and the references on each line.

export type DeclKind =
  | 'interface' | 'type' | 'enum' | 'class' | 'function' | 'variable' | 'namespace' | 'default'
  | 'method' | 'property' | 'constructor' | 'accessor' | 'block'
  | 'instance' | 'macro' | 'table';

export interface Decl {
  /** Qualified name: `User` or `User.save` */
  name: string;
  /** Top-level name this belongs to: `User` for both of the above */
  top: string;
  kind: DeclKind;
  /** 1-based inclusive line range, JSDoc included */
  start: number;
  end: number;
  parent?: Decl;
  /** A test by what is written on it, wherever it is (Rust's `#[test]`) */
  test?: boolean;
}

export interface Binding {
  spec: string;
  /** Name in the source module; '*' for a namespace import, 'default' for a default import */
  imported: string;
}

/** What a reference does with the thing it names, read from the syntax around it. */
export type RefKind = 'calls' | 'extends' | 'uses' | 'uses-type' | 'imports' | 're-exports';

export interface Ref {
  name: string;
  kind: RefKind;
  /** For `ns.member`, `Class.staticMember` and `this.member` */
  member?: string;
  /** `this.member`: name is the enclosing class */
  self?: boolean;
  /** Means the member and nothing else: without a change to it there is no link to its type */
  exact?: boolean;
  /** The member as the type's parents have it: `super.save()`, or what an override overrides */
  inherited?: boolean;
  /** Set when the name is imported inside the function that uses it, not at the top of the file */
  from?: Binding;
}

export interface FileInfo {
  decls: Decl[];
  topNames: Set<string>;
  imports: Map<string, Binding>;
  /** exported name -> where it comes from (re-exports and local aliases) */
  reexports: Map<string, Binding | { local: string }>;
  starExports: string[];
  /** Imports that bring names in without listing them (Haskell's `import Foo`), searched for
   *  a name nothing else explains; `as` is what a qualified use of them writes. With `types`,
   *  `a.b` is member `b` of an imported `a`, not `b` of a module called `a`; with `package`, each of its
   *  names is a module, called after it. */
  open?: { spec: string; as: string; qualified: boolean; hiding: string[]; types?: boolean; package?: boolean }[];
  /** Declarations that are members of a type declared elsewhere, perhaps in another file:
   *  `on` is that type, as a reference from here. */
  members?: { on: Pick<Ref, 'name' | 'member' | 'from'>; member: string; decl: Decl }[];
  /** What each type extends, in languages whose members are looked up through it. A member
   *  is then found by its declaration, not only among what changed. */
  supers?: Map<string, Pick<Ref, 'name' | 'member' | 'from'>[]>;
  /** What a migration creates or changes the shape of, for the queries that name it */
  tables?: Set<string>;
  /** Names that stand for part of a declaration, and the declaration: in languages with a
   *  `scope`, `Type.field` -> `Type`. Looked up when nothing changed has the name itself. */
  parts?: Map<string, string>;
  /** Local name of the default export, if it has one */
  defaultName?: string;
  refsByLine: Map<number, Ref[]>;
}

/** Smallest declarations containing a line (several when they share one range, e.g. `const {a, b} = x`). */
export function declsAt(info: FileInfo, ln: number): Decl[] {
  let best: Decl[] = [];
  let span = Infinity;
  for (const d of info.decls) {
    if (ln < d.start || ln > d.end) continue;
    const s = d.end - d.start;
    if (s < span) { span = s; best = [d]; } else if (s === span) best.push(d);
  }
  return best;
}
