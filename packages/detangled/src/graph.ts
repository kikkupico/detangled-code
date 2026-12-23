import type { FileDiff, Hunk } from './git.js';
import { declsAt, type Decl, type FileInfo, type Ref, type RefKind } from './symbols.js';
import { languageOf } from './languages/index.js';
import { canBeUsed, wordsFor, type FindFiles, type Outside, type OutsideUse } from './outside.js';
import { tablesByLine } from './queries.js';
import type { Rings } from './rings.js';
import type { Resolver } from './resolve.js';

export interface Side {
  read(path: string): string | null;
  resolver: Resolver;
}

export interface ChangeNode {
  id: string;
  file: string;
  symbol: string;
  top: string;
  kind: string;
  headRange?: [number, number];
  baseRange?: [number, number];
  hunks: number[];
  /** hunk id -> indexes into hunk.lines that belong to this node */
  slices: Map<number, number[]>;
  added: number;
  removed: number;
  /** dependency node id -> names it is used through */
  deps: Map<string, Set<string>>;
  /** dependency node id -> every way the code refers to it */
  kinds: Map<string, Set<RefKind>>;
  /** node id -> the name a changed line gives it without using it in code: a comment, a
   *  doc example, a markdown file. Ordered by, but never part of a dependency cycle. */
  mentions: Map<string, Mention>;
  code: boolean;
  test: boolean;
  typeLike: boolean;
  fileIdx: number;
  line: number;
}

/** Where a mention is: a comment in code, or a file that is not code. */
export interface Mention { name: string; where: 'comment' | 'text' }

export interface Ordered {
  /** 1-based reading position */
  index: number;
  node: ChangeNode;
  /** index of the cycle group (strongly connected component) when it has more than one node */
  cycle?: number;
}

/** One file of the diff, as the diff itself counts it. */
export interface FileStat {
  path: string;
  status: FileDiff['status'];
  binary: boolean;
  added: number;
  removed: number;
}

/** The unchanged lines just around a hunk, read from the file, for showing a change in place.
 *  They stop where a neighbouring hunk starts, so they never stand in for changed code. */
export interface HunkContext {
  above: string[];
  below: string[];
  /** The next hunk in the same file, and how many unchanged lines lie between the two. */
  next?: { id: number; gap: number };
}

export interface AnalyzeOptions {
  /** Unchanged lines to show above and below each change; 0 for none. Default 3. */
  context?: number;
  /** Given to also look for what uses the changes from outside the diff. */
  findFiles?: FindFiles;
}

export interface Analysis {
  /** Every file in the diff, in diff order, including ones with no declarations. */
  files: FileStat[];
  /** Languages in the diff that could not be read this time, their grammar being out of reach. */
  unread?: string[];
  /** Missing when it was not looked for. */
  outside?: Outside;
  /** The same, followed outwards. */
  rings?: Rings;
  nodes: ChangeNode[];
  order: Ordered[];
  /** The same changes read top down: each before what it uses. 1-based indexes into `order`. */
  topDown: number[];
  hunks: Map<number, Hunk>;
  /** By hunk id; a hunk with no readable file around it has none. */
  context: Map<number, HunkContext>;
  stats: {
    files: number;
    nodes: number;
    edges: number;
    isolated: number;
    longestChain: number;
    cycles: number;
    largestCycle: number;
    unordered: number;
  };
}

export const TEST_DIR = /(?:^|\/)(?:__tests__|__mocks__|tests?|spec|test-d|e2e)\//;
const TYPE_KINDS = new Set(['interface', 'type', 'enum']);

/** Where a -U0 hunk sits on one side: the first line at or after it, and the first after it.
 *  An empty side names the line before, as git writes it. */
const span = (start: number, count: number) => (count ? [start, start + count] : [start + 1, start + 1]);

function hunkContext(hunks: Hunk[], text: string, useNew: boolean, n: number, into: Map<number, HunkContext>): void {
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  const at = (h: Hunk) => (useNew ? span(h.newStart, h.newCount) : span(h.oldStart, h.oldCount));
  hunks.forEach((h, k) => {
    const [top, bot] = at(h);
    const prevBot = k > 0 ? at(hunks[k - 1])[1] : 1;
    const nextTop = k < hunks.length - 1 ? at(hunks[k + 1])[0] : lines.length + 1;
    into.set(h.id, {
      above: lines.slice(Math.max(prevBot, top - n) - 1, top - 1),
      below: lines.slice(bot - 1, Math.min(nextTop, bot + n) - 1),
      next: k < hunks.length - 1 ? { id: hunks[k + 1].id, gap: nextTop - bot } : undefined,
    });
  });
}

export function analyzeDiff(diffs: FileDiff[], base: Side, head: Side, options: AnalyzeOptions = {}): Analysis {
  const contextLines = options.context ?? 3;
  const context = new Map<number, HunkContext>();
  const nodes = new Map<string, ChangeNode>();
  const byTop = new Map<string, ChangeNode[]>();
  const hunks = new Map<number, Hunk>();
  const renamed = new Map<string, string>();
  for (const d of diffs) if (d.oldPath && d.newPath && d.oldPath !== d.newPath) renamed.set(d.oldPath, d.newPath);
  const keyOf = (side: 'base' | 'head', path: string) => (side === 'base' ? renamed.get(path) ?? path : path);

  /** Where a declaration is looked up: in its file, or in all that share its names. */
  const topKey = (file: string, top: string) => `${languageOf(file)?.scope?.(file) ?? file}#${top}`;
  const parts = new Map<string, string>();
  /** Declarations only one side has: a change to a member of one is a change to all of it. */
  const oneSided = new Set<string>();

  const getNode = (file: string, fileIdx: number, decl: Decl | null, code: boolean, line: number): ChangeNode => {
    const symbol = decl ? decl.name : code ? '(module)' : '(file)';
    const id = `${file}#${symbol}`;
    let n = nodes.get(id);
    if (!n) {
      const lang = languageOf(file);
      const kind = decl ? decl.kind : code ? 'module' : 'file';
      n = {
        id, file, symbol, top: decl ? decl.top : symbol, kind,
        hunks: [], slices: new Map(), added: 0, removed: 0, deps: new Map(), kinds: new Map(), mentions: new Map(), code,
        test: !!decl?.test || TEST_DIR.test(file) || !!lang?.testFile.test(file),
        typeLike: TYPE_KINDS.has(kind) || !!lang?.typeFile?.test(file),
        fileIdx, line,
      };
      nodes.set(id, n);
      if (decl) {
        const k = topKey(file, decl.top);
        byTop.set(k, [...(byTop.get(k) ?? []), n]);
      }
    }
    n.line = Math.min(n.line, line);
    return n;
  };

  const widen = (r: [number, number] | undefined, d: { start: number; end: number }): [number, number] =>
    r ? [Math.min(r[0], d.start), Math.max(r[1], d.end)] : [d.start, d.end];

  /** A member of a class that only exists on one side is reviewed as part of the whole class. */
  const pick = (info: FileInfo, other: FileInfo | null, ln: number): Decl[] =>
    declsAt(info, ln).map((d) => {
      let cur = d;
      while (cur.parent && !(other?.decls.some((o) => o.name === cur.parent!.name))) cur = cur.parent;
      return cur;
    }).filter((d, i, a) => a.indexOf(d) === i);

  const pending: { node: ChangeNode; side: 'base' | 'head'; path: string; info: FileInfo; ref: Ref }[] = [];

  /** Changed lines with SQL on them, by the tables they name; read only beside a migration. */
  const queries: { node: ChangeNode; path: string; table: string }[] = [];
  const migrates = diffs.some((d) => !d.binary && languageOf(d.path)?.name === 'sql');

  diffs.forEach((d, fileIdx) => {
    const lang = d.binary ? null : languageOf(d.path);
    const code = !!lang;
    const bText = code && d.oldPath ? base.read(d.oldPath) : null;
    const hText = code && d.newPath ? head.read(d.newPath) : null;
    const bInfo = bText !== null && d.oldPath ? base.resolver.changed(d.oldPath) : null;
    const hInfo = hText !== null && d.newPath ? head.resolver.changed(d.newPath) : null;
    for (const [info, other] of [[bInfo, hInfo], [hInfo, bInfo]]) {
      if (!info?.supers) continue;
      const there = new Set(other?.decls.map((x) => x.name));
      for (const x of info.decls) if (!there.has(x.name)) oneSided.add(`${d.path}#${x.name}`);
    }
    for (const info of [bInfo, hInfo]) for (const [part, whole] of info?.parts ?? []) parts.set(topKey(d.path, part), whole);
    if (contextLines > 0 && !d.binary && d.hunks.length) {
      // The new file when there is one; a deleted file only has its old side.
      const text = d.newPath ? hText ?? head.read(d.newPath) : d.oldPath ? bText ?? base.read(d.oldPath) : null;
      if (text !== null) hunkContext(d.hunks, text, !!d.newPath, contextLines, context);
    }

    if (!code || (!bInfo && !hInfo)) {
      const n = getNode(d.path, fileIdx, null, false, 0);
      for (const h of d.hunks) {
        hunks.set(h.id, h);
        n.hunks.push(h.id);
        n.slices.set(h.id, h.lines.map((_, i) => i));
        for (const l of h.lines) if (l[0] === '+') n.added++; else if (l[0] === '-') n.removed++;
      }
      return;
    }

    const bTables = migrates && bText !== null ? tablesByLine(d.oldPath!, bText) : null;
    const hTables = migrates && hText !== null ? tablesByLine(d.newPath!, hText) : null;

    for (const h of d.hunks) {
      hunks.set(h.id, h);
      let oldLn = h.oldStart;
      let newLn = h.newStart;
      const owners: ChangeNode[][] = h.lines.map(() => []);
      h.lines.forEach((l, li) => {
        const side = l[0] === '-' ? 'base' : l[0] === '+' ? 'head' : null;
        if (!side) return;
        const ln = side === 'base' ? oldLn++ : newLn++;
        const info = side === 'base' ? bInfo : hInfo;
        const path = side === 'base' ? d.oldPath! : d.newPath!;
        if (!info) return;
        const decls = pick(info, side === 'base' ? hInfo : bInfo, ln);
        // Blank lines, and comments between declarations or class members, say nothing about
        // dependencies; they are attached to a neighbouring line's node below.
        const text = l.slice(1);
        if (!text.trim()) return;
        if ((!decls.length || decls.every((dc) => dc.kind === 'class')) && lang!.comment.test(text)) return;
        const targets = decls.length ? decls.map((dc) => getNode(d.path, fileIdx, dc, true, ln)) : [getNode(d.path, fileIdx, null, true, ln)];
        decls.forEach((dc, i) => {
          const n = targets[i];
          if (side === 'base') n.baseRange = widen(n.baseRange, dc);
          else n.headRange = widen(n.headRange, dc);
        });
        for (const n of targets) {
          if (side === 'base') n.removed++; else n.added++;
          if (!n.hunks.includes(h.id)) n.hunks.push(h.id);
          if (!decls.length) {
            if (side === 'base') n.baseRange = widen(n.baseRange, { start: ln, end: ln });
            else n.headRange = widen(n.headRange, { start: ln, end: ln });
          }
          for (const table of (side === 'base' ? bTables : hTables)?.get(ln) ?? []) queries.push({ node: n, path, table });
          for (const ref of info.refsByLine.get(ln) ?? []) pending.push({ node: n, side, path, info, ref });
        }
        owners[li] = targets;
      });
      if (owners.every((o) => !o.length)) {
        const n = getNode(d.path, fileIdx, null, true, h.newStart);
        n.hunks.push(h.id);
        owners.fill([n]);
        if (h.newCount) n.headRange = widen(n.headRange, { start: h.newStart, end: h.newStart + h.newCount - 1 });
        else n.baseRange = widen(n.baseRange, { start: h.oldStart, end: h.oldStart + h.oldCount - 1 });
        for (const l of h.lines) if (l[0] === '+') n.added++; else if (l[0] === '-') n.removed++;
      }
      // Unowned lines (blanks, comments, "no newline" markers) go with the next owned line, else the previous.
      for (let i = 0; i < owners.length; i++) {
        if (owners[i].length) continue;
        const next = owners.slice(i + 1).find((o) => o.length);
        const prev = owners.slice(0, i).reverse().find((o) => o.length);
        owners[i] = next ?? prev ?? [];
      }
      owners.forEach((os, i) => {
        for (const n of os) {
          const list = n.slices.get(h.id);
          if (list) list.push(i); else n.slices.set(h.id, [i]);
        }
      });
    }
    // A declaration touched only by removed lines may still exist: show where it lives now.
    for (const n of nodes.values()) {
      if (n.file !== d.path || n.headRange || !hInfo) continue;
      const now = hInfo.decls.find((dc) => dc.name === n.symbol);
      if (now) n.headRange = [now.start, now.end];
    }
  });

  type Target = { file: string; name: string; member?: string };
  /** The declaration a reference names, wherever it is. */
  const locate = (r: Resolver, path: string, info: FileInfo, ref: Omit<Ref, 'kind'>): Target | null => {
    let target: Target | null = null;
    const b = ref.self ? undefined : ref.from ?? info.imports.get(ref.name);
    if (b) {
      const mod = r.resolveModule(path, b.spec);
      if (mod) {
        if (b.imported === '*') target = ref.member ? r.resolveExport(mod, ref.member) : null;
        else {
          const t = r.resolveExport(mod, b.imported);
          target = t && { ...t, member: ref.member };
        }
      }
      // `from pkg import utils` then `utils.fn()`: the imported name is a module.
      if (!target && b.imported !== '*' && ref.member) {
        const sub = r.submodule(path, b.spec, b.imported);
        if (sub) target = r.resolveExport(sub, ref.member);
      }
    } else if (info.topNames.has(ref.name)) {
      target = { file: path, name: ref.name, member: ref.member };
    } else {
      for (const o of info.open ?? []) {
        const type = !!o.types && !!ref.member;
        if (ref.member && !type ? o.as !== ref.name : o.qualified || o.hiding.includes(ref.name)) continue;
        const mod = o.package ? r.submodule(path, o.spec, ref.name) : r.resolveModule(path, o.spec);
        target = mod ? r.resolveExport(mod, type ? ref.name : ref.member ?? ref.name) : null;
        if (target && type) target = { ...target, member: ref.member };
        if (target) break;
      }
    }
    return target;
  };

  /** The change to a member of a type, looked for as the language does: on the type, then on
   *  what it extends. Null when the member is declared nowhere in the repo. */
  const findMember = (r: Resolver, side: 'base' | 'head', target: Target, inherited: boolean): ChangeNode[] | null => {
    const seen = new Set<string>();
    const look = (file: string, type: string, member: string, up: boolean): ChangeNode[] | null => {
      if (seen.has(`${file}#${type}.${member}`)) return null;
      seen.add(`${file}#${type}.${member}`);
      const info = r.info(file);
      const own = info?.decls.find((d) => d.name === type);
      if (!info || !own) return null;
      const inFile = keyOf(side, file);
      const near = (d: Decl): ChangeNode[] => {
        for (let p: Decl | undefined = d; p; p = p.parent) {
          const n = nodes.get(`${inFile}#${p.name}`);
          if (n && (p === d || oneSided.has(n.id))) return [n];
        }
        return [];
      };
      if (!up) {
        const d = info.decls.find((x) => x.name === `${type}.${member}`);
        // A nested type is what changed in it, when it is not one change itself.
        if (d) {
          const hit = near(d);
          return hit.length ? hit : (byTop.get(topKey(inFile, d.top)) ?? []).filter((x) => x.symbol.startsWith(`${d.name}.`));
        }
        // Made with the constructor every class has unless it says otherwise.
        if (member === 'constructor') {
          const hit = near(own);
          return hit.length ? hit : (byTop.get(topKey(inFile, own.top)) ?? []).filter((x) => x.symbol.startsWith(`${type}.`) && x.symbol.lastIndexOf('.') <= type.length);
        }
        // An enum's constants and a record's components are part of it.
        if (own.kind === 'enum' || own.kind === 'type') return near(own);
      }
      for (const s of info.supers?.get(type) ?? []) {
        const t = locate(r, file, info, s);
        const hit = t && look(t.file, t.member ? `${t.name}.${t.member}` : t.name, member, false);
        if (hit) return hit;
      }
      return null;
    };
    const dot = target.member!.lastIndexOf('.');
    return look(target.file, dot < 0 ? target.name : `${target.name}.${target.member!.slice(0, dot)}`, target.member!.slice(dot + 1), inherited);
  };

  /** Changed members by the type they are on: `file#Type.member`, the file being the type's. */
  const members = new Map<string, Set<ChangeNode>>();
  for (const d of diffs) {
    for (const side of ['base', 'head'] as const) {
      const path = side === 'base' ? d.oldPath : d.newPath;
      if (d.binary || !path || !languageOf(path)) continue;
      const r = (side === 'base' ? base : head).resolver;
      const info = r.changed(path);
      for (const m of info?.members ?? []) {
        let decl: Decl | undefined = m.decl;
        while (decl && !nodes.has(`${d.path}#${decl.name}`)) decl = decl.parent;
        const type = decl && locate(r, path, info!, m.on);
        if (!type) continue;
        const key = `${topKey(keyOf(side, type.file), type.name)}.${m.member}`;
        members.set(key, (members.get(key) ?? new Set()).add(nodes.get(`${d.path}#${decl!.name}`)!));
      }
    }
  }

  /** The changes a reference leads to, `exact` being those it names themselves. */
  const follow = (side: 'base' | 'head', path: string, info: FileInfo, ref: Ref): { deps: ChangeNode[]; exact: ChangeNode[]; name: string; member?: string } | null => {
    const r = side === 'base' ? base.resolver : head.resolver;
    const target = locate(r, path, info, ref);
    if (!target) return null;
    const inFile = keyOf(side, target.file);
    let all = byTop.get(topKey(inFile, target.name));
    const whole = all ? undefined : parts.get(topKey(inFile, target.name));
    // What a reference to a part of a declaration (`Type.field`) names in it.
    const part = target.member ?? (whole && target.name.split('.').at(-1));
    if (whole) all = byTop.get(topKey(inFile, target.name = whole));
    all ??= [];
    const nests = !!languageOf(target.file)?.nests;
    // A type is its own members, not those of the types written inside it.
    if (nests) all = all.filter((n) => n.symbol.lastIndexOf('.') <= target.name.length);
    const found = target.member && nests ? findMember(r, side, target, !!ref.inherited) : undefined;
    const exact = found !== undefined ? found ?? [] : target.member
      ? [...all.filter((n) => n.symbol === `${target.name}.${target.member}`), ...members.get(`${topKey(inFile, target.name)}.${target.member}`) ?? []] : [];
    // Declared, and not changed: then nothing here depends on a change.
    return { deps: ref.self || ref.exact || exact.length || found ? exact : all, exact, name: target.name, member: part };
  };

  // Resolve references now that every changed declaration has a node.
  for (const { node, side, path, info, ref } of pending) {
    const to = follow(side, path, info, ref);
    if (!to) continue;
    const { exact } = to;
    for (const dep of to.deps) {
      if (dep === node) continue;
      // Members of one class order each other only through an exact `this.member` / `Class.member` reference.
      if (!exact.includes(dep) && dep.file === node.file && dep.top === node.top) continue;
      const via = exact.includes(dep) ? dep.symbol : to.name;
      if (!node.deps.has(dep.id)) node.deps.set(dep.id, new Set());
      node.deps.get(dep.id)!.add(via);
      if (!node.kinds.has(dep.id)) node.kinds.set(dep.id, new Set());
      node.kinds.get(dep.id)!.add(ref.kind);
    }
  }

  const tables = new Map<string, ChangeNode[]>();
  for (const d of diffs) {
    const info = !d.binary && d.newPath && languageOf(d.newPath)?.name === 'sql' ? head.resolver.changed(d.newPath) : null;
    for (const name of info?.tables ?? []) {
      const n = nodes.get(`${d.path}#${name}`);
      if (n) tables.set(name.toLowerCase(), [...(tables.get(name.toLowerCase()) ?? []), n]);
    }
  }
  for (const { node, path, table } of queries) {
    for (const dep of tables.get(table) ?? []) {
      // Migrations run in the order of their names: one builds on those before it.
      if (dep === node || (languageOf(path)?.name === 'sql' && dep.file > node.file)) continue;
      node.deps.set(dep.id, (node.deps.get(dep.id) ?? new Set()).add(dep.symbol));
      node.kinds.set(dep.id, (node.kinds.get(dep.id) ?? new Set<RefKind>()).add('uses'));
    }
  }

  findMentions(nodes, hunks);

  const outside = options.findFiles && findOutside(options.findFiles);

  // Tie-break position: where the declaration sits in the new file; old file only for deleted code.
  for (const n of nodes.values()) n.line = n.headRange?.[0] ?? n.baseRange?.[0] ?? 0;
  const fileStats = diffs.map((d): FileStat => {
    let added = 0, removed = 0;
    for (const h of d.hunks) for (const l of h.lines) if (l[0] === '+') added++; else if (l[0] === '-') removed++;
    return { path: d.path, status: d.status, binary: d.binary, added, removed };
  });
  return { ...order([...nodes.values()], hunks, diffs.length), files: fileStats, context, ...(outside && { outside }) };

  function findOutside(findFiles: FindFiles): Outside {
    const uses = new Map<string, OutsideUse[]>();
    const targets = [...nodes.values()].filter(canBeUsed);
    const nameOf = (n: ChangeNode) => n.symbol.split('.').at(-1)!;
    // A deleted declaration whose name is still declared by the change has moved, and what
    // used it may well use that now.
    const kept = new Set(targets.filter((n) => n.headRange).map(nameOf));
    const gone = (n: ChangeNode) => !n.headRange;
    const sets = targets.filter((n) => !gone(n) || !kept.has(nameOf(n))).flatMap((n) =>
      wordsFor(n, (gone(n) ? base : head).resolver.changed(n.file)?.defaultName === n.symbol));
    if (!sets.length) return { uses, capped: false };
    const found = findFiles(sets);
    const anyGone = targets.some((n) => gone(n) && !kept.has(nameOf(n)));

    /** Whether a change to a declaration touches this part of it. */
    const touched = new Map<string, Set<string>>();
    const touches = (n: ChangeNode, member: string): boolean => {
      let words = touched.get(n.id);
      if (!words) {
        words = new Set([...n.slices].flatMap(([h, at]) => at.flatMap((i) => hunks.get(h)!.lines[i].slice(1).match(/[\w$]+/g) ?? [])));
        touched.set(n.id, words);
      }
      return words.has(member);
    };

    // The lines the change itself wrote are inside it.
    const written = new Map<string, Set<number>>();
    for (const d of diffs) {
      if (!d.newPath) continue;
      const lines = new Set<number>();
      for (const h of d.hunks) for (let i = 0; i < h.newCount; i++) lines.add(h.newStart + i);
      written.set(d.newPath, lines);
    }

    for (const path of found.paths) {
      const lang = languageOf(path);
      const info = lang && head.resolver.changed(path);
      if (!info) continue;
      const text = (head.read(path) ?? '').split('\n');
      const here = new Map<string, OutsideUse>();
      for (const [line, refs] of [...info.refsByLine].sort((a, b) => a[0] - b[0])) {
        if (written.get(path)?.has(line)) continue;
        const decl = declsAt(info, line)[0] as Decl | undefined;
        // So is the rest of a declaration it changes.
        let inside = false;
        for (let d = decl; d && !inside; d = d.parent) inside = nodes.has(`${path}#${d.name}`) && (d === decl || d.kind !== 'class');
        if (inside) continue;
        const test = !!decl?.test || TEST_DIR.test(path) || lang.testFile.test(path);
        for (const ref of refs) {
          if (ref.kind === 'imports' || ref.kind === 're-exports') continue;
          let to = follow('head', path, info, ref);
          if (anyGone && !to?.deps.length) {
            const was = follow('base', path, info, ref);
            // Only what is gone: the head has just said the rest isn't used here.
            if (was) to = { ...was, deps: was.exact.length ? was.exact.filter(gone) : was.deps.filter((n) => gone(n) && n.symbol === was.name) };
          }
          for (const dep of to?.deps ?? []) {
            if (!canBeUsed(dep)) continue;
            const { exact, name, member } = to!;
            const own = nameOf(dep);
            const isMember = dep.symbol !== dep.top;
            // `new Type()` leads to all that changed in a type with no constructor of its own.
            const named = isMember ? exact.includes(dep) && (!member || member.split('.').at(-1) === own) : exact.includes(dep) || dep.symbol === name;
            if (isMember && !named) continue;
            if (gone(dep) && (!named || kept.has(nameOf(dep)) || head.resolver.declares(dep.file, dep.symbol))) continue;
            const part = isMember || !member || member === 'constructor' || touches(dep, member.split('.').at(-1)!);
            const as = test ? 'test' : part && ref.kind !== 'uses-type' ? 'use' : 'type';
            const key = `${dep.id}\0${decl?.name ?? ''}`;
            const known = here.get(key);
            // One entry for each place, showing the most it does.
            if (known && (known.as !== 'type' || as === 'type') && !(known.kind !== 'calls' && ref.kind === 'calls' && known.as === as)) continue;
            const use: OutsideUse = { path, line, within: decl?.name, kind: ref.kind, as, code: (text[line - 1] ?? '').trim() };
            if (known) Object.assign(known, use);
            else {
              here.set(key, use);
              uses.set(dep.id, [...(uses.get(dep.id) ?? []), use]);
            }
          }
        }
      }
    }
    const first = { use: 0, type: 1, test: 2 };
    for (const list of uses.values()) list.sort((a, b) => first[a.as] - first[b.as] || (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
    return { uses, capped: found.capped };
  }
}

/**
 * Mentions: a changed comment or document that names another changed declaration. A doc
 * comment's example calling a new function, a markdown page about it. Matched
 * by name alone, so only on names that say something: one changed declaration has it, it
 * is not a member, an import line or a test, and it is longer than a short word.
 */
function findMentions(nodes: Map<string, ChangeNode>, hunks: Map<number, Hunk>): void {
  const byName = new Map<string, ChangeNode[]>();
  for (const n of nodes.values()) {
    if (!n.code || n.test || n.kind === 'module' || n.kind === 'block' || n.symbol.includes('.') || n.symbol.length < 5) continue;
    byName.set(n.symbol, [...(byName.get(n.symbol) ?? []), n]);
  }
  for (const n of nodes.values()) {
    const comment = n.code ? languageOf(n.file)!.comment : null;
    for (const [h, idxs] of n.slices) {
      const lines = hunks.get(h)!.lines;
      for (const i of idxs) {
        const l = lines[i];
        if (l[0] !== '+' && l[0] !== '-') continue;
        // In code, only a comment: a name the code itself uses was resolved above, and if
        // it did not lead here it is some other thing of the same name.
        if (n.code && !comment!.test(l.slice(1))) continue;
        for (const [name] of l.slice(1).matchAll(/[A-Za-z_$][\w$]*/g)) {
          const hits = byName.get(name);
          if (!hits || hits.length !== 1) continue;
          const t = hits[0];
          if (t === n || n.deps.has(t.id) || t.deps.has(n.id) || (t.file === n.file && t.top === n.top)) continue;
          n.mentions.set(t.id, { name, where: n.code ? 'comment' : 'text' });
        }
      }
    }
  }
}

function rank(n: ChangeNode): number {
  if (!n.code) return 3;
  if (n.test) return 2;
  if (n.typeLike) return 0;
  return 1;
}

function order(all: ChangeNode[], hunks: Map<number, Hunk>, files: number): Analysis {
  const nodes = all.slice().sort((a, b) => a.fileIdx - b.fileIdx || a.line - b.line || a.id.localeCompare(b.id));
  const idx = new Map(nodes.map((n, i) => [n.id, i]));

  // Tarjan's strongly connected components (iterative).
  const index: number[] = new Array(nodes.length).fill(-1);
  const low: number[] = new Array(nodes.length).fill(0);
  const onStack: boolean[] = new Array(nodes.length).fill(false);
  const stack: number[] = [];
  const comp: number[] = new Array(nodes.length).fill(-1);
  const comps: number[][] = [];
  const adj = nodes.map((n) => [...n.deps.keys()].map((id) => idx.get(id)!).sort((a, b) => a - b));
  let counter = 0;
  for (let s = 0; s < nodes.length; s++) {
    if (index[s] !== -1) continue;
    const work: [number, number][] = [[s, 0]];
    while (work.length) {
      const top = work[work.length - 1];
      const [v, i] = top;
      if (i === 0 && index[v] === -1) {
        index[v] = low[v] = counter++;
        stack.push(v);
        onStack[v] = true;
      }
      if (i < adj[v].length) {
        top[1]++;
        const w = adj[v][i];
        if (index[w] === -1) work.push([w, 0]);
        else if (onStack[w]) low[v] = Math.min(low[v], index[w]);
        continue;
      }
      work.pop();
      if (work.length) {
        const u = work[work.length - 1][0];
        low[u] = Math.min(low[u], low[v]);
      }
      if (low[v] === index[v]) {
        const c: number[] = [];
        let w: number;
        do {
          w = stack.pop()!;
          onStack[w] = false;
          comp[w] = comps.length;
          c.push(w);
        } while (w !== v);
        comps.push(c.sort((a, b) => a - b));
      }
    }
  }

  // A depth-first walk of the condensed graph, from the changes nothing else in the
  // change uses. Its post-order is the bottom-up reading: each change right after what it
  // uses, so a helper sits next to its caller. Ties, for the starting points and for the
  // dependencies of one change alike: types first, tests last, then file order, then line.
  const cDeps = comps.map(() => new Set<number>());
  const used = comps.map(() => false);
  const named = nodes.map((n) => [...n.mentions.keys()].map((id) => idx.get(id)!));
  nodes.forEach((_, v) => {
    for (const w of [...adj[v], ...named[v]]) {
      if (comp[w] !== comp[v]) {
        cDeps[comp[v]].add(comp[w]);
        used[comp[w]] = true;
      }
    }
  });
  const key = (c: number): [number, number, number] => {
    const ns = comps[c].map((i) => nodes[i]);
    return [Math.min(...ns.map(rank)), Math.min(...ns.map((n) => n.fileIdx)), Math.min(...ns.map((n) => n.line))];
  };
  const keys = comps.map((_, c) => key(c));
  const cmp = (a: number, b: number) => keys[a][0] - keys[b][0] || keys[a][1] - keys[b][1] || keys[a][2] - keys[b][2] || a - b;
  const children = cDeps.map((s) => [...s].sort(cmp));
  const byKey = comps.map((_, c) => c).sort(cmp);
  // A file's import lines use things but say little: a walk starts from a declaration
  // before it starts from them.
  const imports = (c: number) => comps[c].every((i) => nodes[i].kind === 'module');
  const roots = byKey.filter((c) => !used[c])
    .sort((a, b) => keys[a][0] - keys[b][0] || Number(imports(a)) - Number(imports(b)) || cmp(a, b));
  const starts = [...roots, ...byKey];
  const seq: number[] = [];
  const visited = new Array(comps.length).fill(false);
  for (const s of starts) {
    if (visited[s]) continue;
    visited[s] = true;
    const work: [number, number][] = [[s, 0]];
    while (work.length) {
      const top = work[work.length - 1];
      const kids = children[top[0]];
      if (top[1] < kids.length) {
        const w = kids[top[1]++];
        if (!visited[w]) { visited[w] = true; work.push([w, 0]); }
        continue;
      }
      work.pop();
      seq.push(top[0]);
    }
  }

  const result: Ordered[] = [];
  let cycles = 0;
  let largestCycle = 0;
  for (const c of seq) {
    const members = comps[c];
    const cyc = members.length > 1 ? ++cycles : undefined;
    largestCycle = Math.max(largestCycle, members.length > 1 ? members.length : 0);
    for (const i of members) result.push({ index: result.length + 1, node: nodes[i], cycle: cyc });
  }
  // Top down: a change once everything that uses it has been read, and then, while they
  // are ready, what it uses (a stack, so the walk still goes deep before it goes wide).
  // Tests and import lines use a great deal and are read last, so they hold nothing back.
  const weak = (c: number) => comps[c].every((i) => nodes[i].test || nodes[i].kind === 'module' || !nodes[i].code);
  const waiting = comps.map(() => 0);
  comps.forEach((_, c) => { if (!weak(c)) for (const d of children[c]) waiting[d]++; });
  // It opens on what the change does, so code before the types nothing else uses.
  const lead = (c: number) => (keys[c][0] === 1 ? 0 : keys[c][0] === 0 ? 1 : keys[c][0]);
  // Where it can start: whatever nothing waits on, including what only tests and import
  // lines use (a new function a re-export and a test reach is still an entry point).
  const todo = byKey.filter((c) => waiting[c] === 0)
    .sort((a, b) => lead(a) - lead(b) || Number(imports(a)) - Number(imports(b)) || cmp(a, b))
    .reverse();
  const downSeq: number[] = [];
  const done = new Array(comps.length).fill(false);
  let left = comps.length;
  while (left) {
    // A mention can close a loop the dependency cycles do not cover; then nothing is ready,
    // and the walk goes on from the first change still unread.
    if (!todo.length) todo.push(byKey.find((c) => !done[c])!);
    const c = todo.pop()!;
    if (done[c]) continue;
    left--;
    done[c] = true;
    downSeq.push(c);
    if (weak(c)) continue;
    const ready = children[c].filter((d) => --waiting[d] === 0);
    for (let k = ready.length - 1; k >= 0; k--) todo.push(ready[k]);
  }
  const at = new Map(result.map((o) => [o.node.id, o.index]));
  const topDown = downSeq.flatMap((c) => comps[c].map((i) => at.get(nodes[i].id)!));

  // Longest dependency chain, counted in nodes.
  const depth = new Map<string, number>();
  for (const { node } of result) {
    let d = 1;
    for (const id of node.deps.keys()) d = Math.max(d, (depth.get(id) ?? 0) + 1);
    depth.set(node.id, d);
  }
  const code = result.filter((o) => o.node.code);
  const users = new Set<string>();
  for (const n of nodes) for (const id of n.deps.keys()) users.add(id);
  return {
    files: [], // filled in by analyzeDiff, which has the diff
    context: new Map(), // likewise
    nodes,
    order: result,
    topDown,
    hunks,
    stats: {
      files,
      nodes: code.length,
      edges: nodes.reduce((s, n) => s + n.deps.size, 0),
      isolated: code.filter((o) => o.node.deps.size === 0 && !users.has(o.node.id)).length,
      longestChain: Math.max(0, ...code.map((o) => depth.get(o.node.id) ?? 0)),
      cycles,
      largestCycle,
      unordered: result.length - code.length,
    },
  };
}
