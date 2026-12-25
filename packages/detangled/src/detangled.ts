import type { Analysis, ChangeNode, Mention, Ordered } from './graph.js';
import type { Range } from './git.js';
import { canBeUsed, type OutsideUse } from './outside.js';
import { label, slicesOf, where } from './render.js';

/**
 * The analysis as a Detangled graph (YAML, format version 2): one node per changed
 * declaration, each holding its slice of the diff; groups for folders and, inside them,
 * files; detangled's dependencies as parent edges.
 *
 * Detangled requires a DAG, and detangled's dependencies can form cycles. Only edges that
 * point backwards in the bottom-up order become parents; the ones that close a cycle
 * are named in the node's text instead, so no dependency disappears silently.
 */
/** Where a range came from, when it is a pull request: the viewer links to it. */
export interface PrSource { repo: string; number: number }

export function renderDetangled(a: Analysis, range: Range, title?: string, pr?: PrSource): string {
  const pos = new Map(a.order.map((o) => [o.node.id, o.index]));
  const byIndex = new Map(a.order.map((o) => [o.index, o]));

  const ids = new Ids();
  const nodeId = new Map<number, string>();
  // A file's import lines keep `imports` in their id, which links already point at; only
  // the name they are shown by is the file's.
  for (const o of a.order) nodeId.set(o.index, ids.take(`n${o.index}_${slug(o.node.kind === 'module' && o.node.code ? 'imports' : shortName(o)).slice(0, 32)}`));

  // Groups: a folder per directory that holds changes, a file inside it per changed code
  // file. A non-code file has one node and goes straight into its folder. A folder whose
  // only change is one code file is left out: it would be a box holding one box, and the
  // file's group already carries the full path.
  const folderOf = (file: string) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');
  const folderId = new Map<string, string>();
  const fileId = new Map<string, string>();
  const folderFiles = new Map<string, Set<string>>();
  for (const o of a.order) {
    const dir = folderOf(o.node.file);
    if (!folderId.has(dir)) folderId.set(dir, ids.take(`dir_${slug(dir || 'root')}`));
    if (!folderFiles.has(dir)) folderFiles.set(dir, new Set());
    folderFiles.get(dir)!.add(o.node.file);
    if (o.node.code && !fileId.has(o.node.file)) fileId.set(o.node.file, ids.take(`file_${slug(o.node.file)}`));
  }
  for (const [dir, files] of folderFiles) {
    if (files.size === 1 && fileId.has([...files][0])) folderId.delete(dir);
  }
  const groupOf = (o: Ordered) => fileId.get(o.node.file) ?? folderId.get(folderOf(o.node.file))!;

  // Parents: dependencies earlier in the bottom-up order. The rest close a cycle.
  const parents = new Map<number, number[]>();
  const backEdges = new Map<number, number[]>();
  for (const o of a.order) {
    const deps = [...o.node.deps.keys()].map((id) => pos.get(id)!).sort((x, y) => x - y);
    parents.set(o.index, deps.filter((i) => i < o.index));
    backEdges.set(o.index, deps.filter((i) => i > o.index));
  }
  // Mentions: a changed line names another change without its code using it. Drawn as a
  // typed edge where it points back in the order, like a dependency; one that points
  // forward closed a loop and is named in the text instead.
  const MENTIONED: Record<Mention['where'], string> = { comment: 'in a comment', text: 'in the text' };
  const mentionParents = new Map<number, [number, Mention][]>();
  const laterMentions = new Map<number, number[]>();
  for (const o of a.order) {
    const ms = [...o.node.mentions].map(([id, m]) => [pos.get(id)!, m] as [number, Mention]).sort((x, y) => x[0] - y[0]);
    mentionParents.set(o.index, ms.filter(([i]) => i < o.index));
    laterMentions.set(o.index, ms.filter(([i]) => i > o.index).map(([i]) => i));
  }

  const printed = new Set<string>();
  const nodes: string[] = [];
  const out: string[] = [];

  out.push('meta:', '  version: 2', `  title: ${q(title ?? `detangled · ${range.label}`)}`, '  description: |');
  const st = a.stats;
  out.push(...block([
    'Each node is one changed declaration with its slice of the diff. '
    + 'Boxes group declarations by folder, then by file. An edge means a changed line of the child refers to the parent, '
    + 'and says how: tests, extends, calls, uses, uses type, imports or re-exports it, or only names it in a comment or a document. '
    + 'Edges are syntactic, found without a type checker.',
    ...(st.nodes && st.isolated / st.nodes > 0.6 ? ['', `${st.isolated} of ${st.nodes} changes are isolated, so the order adds little for this change.`] : []),
    ...(st.cycles ? ['', `${st.cycles} dependency cycle${st.cycles > 1 ? 's' : ''}: edges that would close a cycle are listed in the node text rather than drawn.`] : []),
  ].join('\n'), '    '));

  // The change itself, as data for the viewer's summary: where it came from, and every
  // file with its size, what kind of file it is, and which node to open for it.
  out.push('  change:', `    label: ${q(range.label)}`, `    base: ${q(range.base)}`);
  if (range.head) out.push(`    head: ${q(range.head)}`);
  if (pr) out.push(`    repo: ${q(pr.repo)}`, `    number: ${pr.number}`, `    url: ${q(`https://github.com/${pr.repo}/pull/${pr.number}`)}`);
  out.push(`    dependencies: ${st.edges}`, '    files:');
  for (const f of a.files) {
    const os = a.order.filter((o) => o.node.file === f.path);
    const role = os.length === 0 || os.some((o) => !o.node.code) ? 'other'
      : os.every((o) => o.node.test) ? 'test'
      : os.every((o) => o.node.typeLike) ? 'types'
      : 'source';
    const node = fileId.get(f.path) ?? (os.length ? nodeId.get(os[0].index) : undefined);
    out.push(`      - { path: ${q(f.path)}, status: ${f.status}, added: ${f.added}, removed: ${f.removed}, decls: ${os.filter((o) => o.node.code).length}, role: ${role}${f.binary ? ', binary: true' : ''}${node ? `, node: ${node}` : ''} }`);
  }

  const roots = a.order.filter((o) => !parents.get(o.index)!.length && !mentionParents.get(o.index)!.length).map((o) => nodeId.get(o.index)!);
  out.push(`  start: [${roots.join(', ')}]`);

  // The reading orders, each naming every change once. Groups are left out: the reading
  // column is a flat list, and the map draws its regions whatever the order.
  // The first is the one a graph opens on.
  const size = (o: Ordered) => o.node.added + o.node.removed;
  const bySize = (dir: 1 | -1) => (x: Ordered, y: Ordered) =>
    // Changes with no lines of their own (binary files, a lone rename) go last either way.
    Number(size(x) === 0) - Number(size(y) === 0) || dir * (size(x) - size(y)) || x.index - y.index;
  const byPath = (x: Ordered, y: Ordered) =>
    (x.node.file < y.node.file ? -1 : x.node.file > y.node.file ? 1 : 0) || x.node.line - y.node.line || x.index - y.index;
  // The dependency orders read tests last; here each one moves up to just after the last
  // change it uses, so a test sits beside the code it exercises. Every order is written
  // that way, and the viewer offers to send the tests to the end instead.
  const inline = (seq: number[]): number[] => {
    const out = seq.filter((i) => !byIndex.get(i)!.node.test);
    // In the order's own order, so a test helper is placed before the tests that use it;
    // one that uses nothing changed stays at the end, still ahead of them.
    for (const i of seq.filter((i) => byIndex.get(i)!.node.test)) {
      const deps = [...byIndex.get(i)!.node.deps.keys()].map((id) => out.indexOf(pos.get(id)!)).filter((k) => k >= 0);
      out.splice(deps.length ? Math.max(...deps) + 1 : out.length, 0, i);
    }
    return out;
  };
  // The first full tour is the one the viewer opens on, so it is the CLI's own order:
  // bottom up, each change after what it uses, as the terminal prints it.
  const tours: [string, number[]][] = [
    ['Bottom up', inline(a.order.map((o) => o.index))],
    ['Top down', inline(a.topDown)],
    ['File order', a.order.slice().sort(byPath).map((o) => o.index)],
    ['Smallest first', a.order.slice().sort(bySize(1)).map((o) => o.index)],
    ['Largest first', a.order.slice().sort(bySize(-1)).map((o) => o.index)],
  ];
  out.push('  tours:');
  for (const [name, seq] of tours) out.push(`    - title: ${q(name)}`, `      nodes: [${seq.map((i) => nodeId.get(i)!).join(', ')}]`);
  // An empty range has none, and a bare `nodes:` would be null, not an empty mapping.
  out.push(a.order.length ? 'nodes:' : 'nodes: {}');

  for (const [dir, gid] of folderId) {
    const files = [...folderFiles.get(dir)!];
    const count = a.order.filter((o) => folderOf(o.node.file) === dir).length;
    out.push(`  ${gid}:`, `    title: ${q(dir ? `${dir}/` : 'Repository root')}`, `    short_title: ${q(dir ? `${dir.split('/').slice(-2).join('/')}/` : 'root')}`,
      '    emoji: "📁"', '    kind: group', '    content: |');
    out.push(...block(`${count} change${count > 1 ? 's' : ''} in ${files.length} file${files.length > 1 ? 's' : ''}: ${files.map((f) => `\`${f.split('/').pop()}\``).join(', ')}.`));
    out.push('    parents: []');
  }
  for (const [file, gid] of fileId) {
    const os = a.order.filter((o) => o.node.file === file);
    const add = os.reduce((s, o) => s + o.node.added, 0);
    const del = os.reduce((s, o) => s + o.node.removed, 0);
    // Inside its folder a file goes by its name; standing alone it keeps the folder it is
    // in, or a lone index.ts would say nothing about where it is.
    const folder = folderId.get(folderOf(file));
    const short = folder ? file.split('/').pop()! : file.split('/').slice(-2).join('/');
    out.push(`  ${gid}:`, `    title: ${q(file)}`, `    short_title: ${q(short)}`, '    emoji: "📄"', '    kind: group', '    content: |');
    out.push(...block(`\`${file}\`: ${os.length} changed declaration${os.length > 1 ? 's' : ''}, +${add} −${del}.`));
    out.push('    parents: []', ...(folder ? [`    group: ${folder}`] : []));
  }

  for (const o of a.order) {
    const n = o.node;
    const lines: string[] = [`\`${where(n)}\` · +${n.added} −${n.removed}`];
    if (o.cycle) lines.push('', `In dependency cycle ${o.cycle}.`);
    const back = backEdges.get(o.index)!;
    if (back.length) {
      lines.push('', `Also uses (not drawn: it would close a dependency cycle): ${back.map((i) => `[${shortName(byIndex.get(i)!)}](node:${nodeId.get(i)})`).join(', ')}.`);
    }
    const later = laterMentions.get(o.index)!;
    if (later.length) {
      lines.push('', `Also names (not drawn: it would close a loop): ${later.map((i) => `[${shortName(byIndex.get(i)!)}](node:${nodeId.get(i)})`).join(', ')}.`);
    }
    const diff = slicesOf(a, o, printed).flatMap((s) => [s.header, ...s.lines]);
    if (diff.length) {
      const fence = '`'.repeat(Math.max(3, longestRun(diff, '`') + 1));
      // The path rides in the info string so the viewer can pick a grammar for the
      // highlighter. A backtick there would end a backtick fence's info string early.
      lines.push('', `${fence}diff ${clean(n.file).replace(/[`\s]+/g, '_')}`, ...diff, fence);
    } else {
      lines.push('', '_No lines of its own: they are shown with an earlier change._');
    }
    nodes.push(
      `  ${nodeId.get(o.index)}:`,
      `    title: ${q(!n.code ? n.file : n.kind === 'module' ? baseName(n.file) : label(n))}`,
      `    short_title: ${q(shortName(o))}`,
      `    emoji: ${q(EMOJI[n.code ? (n.test ? 'block' : n.kind) : 'file'] ?? '🔹')}`,
      '    content: |',
      ...block(lines.join('\n')),
      `    parents: [${[
        ...parents.get(o.index)!.map((i) => `{ id: ${nodeId.get(i)!}, rel: [${kindsOf(n, byIndex.get(i)!.node.id).join(', ')}]${viaClass(n, byIndex.get(i)!.node)} }`),
        ...mentionParents.get(o.index)!.map(([i, m]) => `{ id: ${nodeId.get(i)!}, rel: [names], note: ${q(MENTIONED[m.where])} }`),
      ].join(', ')}]`,
      `    group: ${groupOf(o)}`,
      ...outsideOf(a, n),
    );
  }
  return [...out, ...nodes, ...reachOf(a, nodeId, pos)].join('\n') + '\n';
}

/** The rings of code around the change, each place with what it uses in the ring before. */
function reachOf(a: Analysis, nodeId: Map<number, string>, pos: Map<string, number>): string[] {
  const places = [...(a.rings?.places ?? [])];
  if (!places.length) return [];
  const ids = new Map(places.map(([key], i) => [key, `r${i + 1}`]));
  const idOf = (key: string) => ids.get(key) ?? nodeId.get(pos.get(key)!);
  return ['reach:', `  files: ${a.rings!.files}`, `  capped: ${a.rings!.capped}`, '  places:', ...places.map(([key, p]) => {
    const code = p.code.length > 160 ? `${p.code.slice(0, 159)}…` : p.code;
    return `    - { id: ${ids.get(key)}, ring: ${p.ring}, path: ${q(p.path)}, line: ${p.line}${p.within ? `, in: ${q(p.within)}` : ''}, uses: [${[...p.uses].map(idOf).filter(Boolean).join(', ')}], code: ${q(code)} }`;
  })];
}

/** How many uses of one change are listed, of each sort; all are counted. */
const LISTED = { use: 40, type: 10, test: 10 };

/** What uses a change from outside the diff. A new declaration nothing uses says nothing. */
function outsideOf(a: Analysis, n: ChangeNode): string[] {
  if (!a.outside || !canBeUsed(n)) return [];
  const all = a.outside.uses.get(n.id) ?? [];
  if (!all.length && (!n.baseRange || !n.headRange)) return [];
  const of = (as: OutsideUse['as']) => all.filter((u) => u.as === as);
  const sorts = (['use', 'type', 'test'] as const).map((as) => [as, of(as)] as const);
  const out = [`    outside: { ${sorts.map(([as, us]) => `${as}: ${us.length}`).join(', ')}${n.headRange ? '' : ', deleted: true'}${a.outside.capped ? ', capped: true' : ''} }`];
  if (!all.length) return out;
  out.push('    outside_uses:');
  for (const [as, us] of sorts) {
    for (const u of us.slice(0, LISTED[as])) {
      const code = u.code.length > 160 ? `${u.code.slice(0, 159)}…` : u.code;
      out.push(`      - { as: ${as}, rel: ${u.kind}, path: ${q(u.path)}, line: ${u.line}${u.within ? `, in: ${q(u.within)}` : ''}, code: ${q(code)} }`);
    }
  }
  return out;
}

const EMOJI: Record<string, string> = {
  interface: '🧩', type: '🔷', enum: '🔢', class: '🏛️', function: '⚙️', variable: '📦', namespace: '🗂️',
  default: '⭐', method: '⚙️', property: '🏷️', constructor: '🏗️', accessor: '🏷️', block: '🧪', instance: '🔌', macro: '🪄', table: '🗃️', module: '📥', file: '📄',
};

/**
 * Every way a change refers to one it depends on, strongest first: what a reader most
 * needs to know about the link comes first, and the viewer shows that one.
 */
const STRENGTH = ['tests', 'extends', 'calls', 'uses', 'uses-type', 'imports', 're-exports'] as const;
function kindsOf(n: ChangeNode, dep: string): string[] {
  const ks = new Set<string>(n.kinds.get(dep) ?? ['uses']);
  if (n.test) ks.add('tests');
  return STRENGTH.filter((k) => ks.has(k));
}

/** The class a link to one of its members comes from, when the code names only the class: a
 *  use of `User` depends on every changed member of it. The viewer shows those as one. */
function viaClass(n: ChangeNode, dep: ChangeNode): string {
  if (dep.symbol === dep.top || n.deps.get(dep.id)!.has(dep.symbol)) return '';
  return `, via: ${q(dep.top)}`;
}

/** The label on the canvas: the declaration without test nesting or its class. */
function shortName(o: Ordered): string {
  const n = o.node;
  // A file's imports and other top-level lines go by the file's name: "imports" said
  // nothing in a link ("imports imports it"), and there is one such change per file.
  if (!n.code || n.kind === 'module') return baseName(n.file);
  if (n.kind === 'block') return n.symbol.split(' › ').pop()!.replace(/^(describe|it|test)\((["'`])(.*)\2\)$/, '$3');
  return n.symbol;
}

function baseName(file: string): string {
  return file.split('/').pop()!;
}

function longestRun(lines: string[], ch: string): number {
  let max = 0;
  for (const l of lines) for (const m of l.matchAll(new RegExp(`\\${ch}+`, 'g'))) max = Math.max(max, m[0].length);
  return max;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'x';
}

/** Unique ids: a collision gets a numeric suffix. */
class Ids {
  private used = new Set<string>();
  take(id: string): string {
    let out = id, k = 2;
    while (this.used.has(out)) out = `${id}_${k++}`;
    this.used.add(out);
    return out;
  }
}

/** A double-quoted YAML scalar (JSON strings are valid YAML). */
function q(s: string): string {
  return JSON.stringify(clean(s));
}

/** Lines of a literal block scalar. */
function block(text: string, indent = '      '): string[] {
  return clean(text).split('\n').map((l) => (l ? indent + l : ''));
}

/** YAML refuses most C0 control characters, even in a block scalar, and takes a carriage
 *  return inside a line for the end of it. */
function clean(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f﻿]|\r(?!\n|$)/g, '�');
}
