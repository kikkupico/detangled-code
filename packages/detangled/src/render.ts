import type { Analysis, ChangeNode, Ordered } from './graph.js';
import type { Hunk, Range } from './git.js';

export interface Style {
  bold(s: string): string;
  dim(s: string): string;
  red(s: string): string;
  green(s: string): string;
  cyan(s: string): string;
  magenta(s: string): string;
}

export function style(color: boolean): Style {
  const w = (open: number, close: number) => (s: string) => (color ? `\x1b[${open}m${s}\x1b[${close}m` : s);
  return { bold: w(1, 22), dim: w(2, 22), red: w(31, 39), green: w(32, 39), cyan: w(36, 39), magenta: w(35, 39) };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const short = (sha: string | null) => (sha ? sha.slice(0, 7) : 'worktree');

function where(n: ChangeNode): string {
  const r = n.headRange ?? n.baseRange;
  const lines = !r ? '' : r[0] === r[1] ? `:${r[0]}` : `:${r[0]}-${r[1]}`;
  return `${n.file}${lines}${!n.headRange && n.baseRange ? ' (removed)' : ''}`;
}

function label(n: ChangeNode): string {
  if (!n.code) return 'file';
  if (n.kind === 'module') return 'module-level';
  if (n.kind === 'block') return n.symbol;
  return `${n.kind} ${n.symbol}`;
}

function counts(n: ChangeNode, s: Style): string {
  return [n.added ? s.green(`+${n.added}`) : '', n.removed ? s.red(`-${n.removed}`) : ''].filter(Boolean).join(' ');
}

function depList(o: Ordered, pos: Map<string, number>): string[] {
  return [...o.node.deps.entries()]
    .map(([id, via]) => ({ i: pos.get(id)!, via: [...via].join(', ') }))
    .sort((a, b) => a.i - b.i)
    .map((d) => `${d.i} ${d.via}`);
}

export function summary(a: Analysis, range: Range): string {
  const st = a.stats;
  return `${range.label} (${short(range.base)}..${short(range.head)}) · ${plural(st.nodes, 'change')} in ${plural(st.files, 'file')} · ${plural(st.edges, 'dependency', 'dependencies')}`
    + (st.cycles ? ` · ${plural(st.cycles, 'cycle')}` : '');
}

function footer(a: Analysis): string {
  const st = a.stats;
  return `graph: ${st.nodes} nodes · ${st.edges} edges · ${st.isolated} isolated · longest chain ${st.longestChain}`
    + (st.cycles ? ` · largest cycle ${st.largestCycle}` : '');
}

export function renderList(a: Analysis, range: Range, s: Style): string {
  const pos = new Map(a.order.map((o) => [o.node.id, o.index]));
  const code = a.order.filter((o) => o.node.code);
  const rest = a.order.filter((o) => !o.node.code);
  const w = String(a.order.length).length;
  const lw = Math.min(44, Math.max(10, ...code.map((o) => label(o.node).length)));
  const out = [s.bold(`detangled  ${summary(a, range)}`), ''];
  if (!a.files.length) return `${out[0]}\n\n  No changes in this range.\n`;
  code.forEach((o, k) => {
    const prev = code[k - 1]?.cycle;
    const next = code[k + 1]?.cycle;
    const mark = !o.cycle ? ' ' : prev !== o.cycle ? '┐' : next !== o.cycle ? '┘' : '│';
    const lab = label(o.node);
    const deps = depList(o, pos);
    out.push(
      `${String(o.index).padStart(w + 2)}${s.magenta(mark)} ${s.bold(lab.length > lw ? lab.slice(0, lw - 1) + '…' : lab.padEnd(lw))}  `
      + `${s.cyan(where(o.node))}  ${counts(o.node, s)}`
      + (deps.length ? s.dim(`  ← ${deps.join('; ')}`) : ''),
    );
  });
  if (rest.length) {
    out.push('', s.dim('  not analyzed (non-code or binary):'));
    for (const o of rest) out.push(`${String(o.index).padStart(w + 2)}  ${s.cyan(o.node.file)}  ${counts(o.node, s)}`);
  }
  out.push('', s.dim(footer(a)));
  return out.join('\n') + '\n';
}

/** Consecutive runs of sorted indexes. */
function runs(idxs: number[]): number[][] {
  const out: number[][] = [];
  for (const i of [...idxs].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && last[last.length - 1] === i - 1) last.push(i);
    else out.push([i]);
  }
  return out;
}

export interface Slice {
  header: string;
  lines: string[];
}

/** One run of a hunk's lines being built into a slice: where it starts on each side, and
 *  whether it reaches the hunk's first and last lines, where its context can go. */
interface Piece {
  hunk: number;
  lines: string[];
  old: number;
  new: number;
  top: boolean;
  bottom: boolean;
}

function piece(h: Hunk, run: number[]): Piece {
  // The next old and new line numbers, walking the hunk; an empty side starts after the
  // line git names.
  let o = h.oldCount ? h.oldStart : h.oldStart + 1;
  let n = h.newCount ? h.newStart : h.newStart + 1;
  for (let i = 0; i < run[0]; i++) {
    if (h.lines[i][0] === '-') o++;
    else if (h.lines[i][0] === '+') n++;
  }
  let last = h.lines.length - 1;
  while (last > 0 && h.lines[last][0] === '\\') last--;
  return { hunk: h.id, lines: run.map((i) => h.lines[i]), old: o, new: n, top: run[0] === 0, bottom: run[run.length - 1] >= last };
}

/** A unified-diff header for a slice. An empty side names the line before it, as git does. */
function sliceHeader(p: Piece, file: string): string {
  const oCount = p.lines.filter((l) => l[0] === '-' || l[0] === ' ').length;
  const nCount = p.lines.filter((l) => l[0] === '+' || l[0] === ' ').length;
  return `@@ -${oCount ? p.old : p.old - 1},${oCount} +${nCount ? p.new : p.new - 1},${nCount} @@ ${file}`;
}

/**
 * The diff lines of one node, cut into runs with their own @@ headers, each with the
 * unchanged lines around it where it meets the edge of its hunk. Two runs whose context
 * would meet are joined into one, with the unchanged lines between them. A line already
 * shown for an earlier node (recorded in `printed`) is not shown again.
 */
export function slicesOf(a: Analysis, o: Ordered, printed: Set<string>): Slice[] {
  const out: Piece[] = [];
  for (const id of o.node.hunks) {
    const h = a.hunks.get(id)!;
    const ctx = a.context.get(id);
    const idxs = (o.node.slices.get(id) ?? []).filter((i) => !printed.has(`${id}:${i}`));
    for (const run of runs(idxs)) {
      for (const i of run) printed.add(`${id}:${i}`);
      const p = piece(h, run);
      const prev = out[out.length - 1];
      const pctx = prev && a.context.get(prev.hunk);
      // The unchanged lines between the previous run's hunk and this one, when both
      // runs reach across to them and there are few enough to show whole.
      if (prev?.bottom && p.top && pctx?.next?.id === id && ctx && pctx.next.gap <= pctx.below.length + ctx.above.length) {
        const gap = pctx.next.gap;
        const between = [...pctx.below.slice(0, gap), ...ctx.above.slice(ctx.above.length - Math.max(0, gap - pctx.below.length))].slice(0, gap);
        prev.lines.push(...between.map((l) => ' ' + l), ...p.lines);
        prev.hunk = id;
        prev.bottom = p.bottom;
        continue;
      }
      if (prev?.bottom && pctx) prev.lines.push(...pctx.below.map((l) => ' ' + l));
      if (p.top && ctx) {
        p.lines.unshift(...ctx.above.map((l) => ' ' + l));
        p.old -= ctx.above.length;
        p.new -= ctx.above.length;
      }
      out.push(p);
    }
  }
  const last = out[out.length - 1];
  const lctx = last && a.context.get(last.hunk);
  if (last?.bottom && lctx) last.lines.push(...lctx.below.map((l) => ' ' + l));
  return out.map((p) => ({ header: sliceHeader(p, o.node.file), lines: p.lines }));
}

export { label, where };

export function renderPatch(a: Analysis, range: Range, s: Style): string {
  const pos = new Map(a.order.map((o) => [o.node.id, o.index]));
  const printed = new Set<string>();
  const out = [s.bold(`detangled  ${summary(a, range)}`), ''];
  const total = a.order.length;
  for (const o of a.order) {
    const deps = depList(o, pos);
    out.push(s.bold(s.magenta(`━━ ${o.index}/${total}  ${label(o.node)}`)) + `  ${s.cyan(where(o.node))}`
      + (o.cycle ? s.magenta(`  (cycle ${o.cycle})`) : '')
      + (deps.length ? s.dim(`  ← ${deps.join('; ')}`) : ''));
    for (const sl of slicesOf(a, o, printed)) {
      out.push(s.cyan(sl.header));
      for (const l of sl.lines) out.push(l[0] === '+' ? s.green(l) : l[0] === '-' ? s.red(l) : s.dim(l));
    }
    out.push('');
  }
  out.push(s.dim(footer(a)));
  return out.join('\n') + '\n';
}

export function renderJson(a: Analysis, range: Range): string {
  const pos = new Map(a.order.map((o) => [o.node.id, o.index]));
  return JSON.stringify({
    base: range.base,
    head: range.head,
    range: range.label,
    stats: a.stats,
    order: a.order.map((o) => ({
      index: o.index,
      id: o.node.id,
      file: o.node.file,
      symbol: o.node.symbol,
      kind: o.node.kind,
      analyzed: o.node.code,
      test: o.node.test,
      headLines: o.node.headRange ?? null,
      baseLines: o.node.baseRange ?? null,
      added: o.node.added,
      removed: o.node.removed,
      cycle: o.cycle ?? null,
      dependsOn: [...o.node.deps.entries()].map(([id, via]) => ({ index: pos.get(id), id, via: [...via] })),
      hunks: o.node.hunks.map((id) => a.hunks.get(id)!.header),
    })),
  }, null, 2) + '\n';
}

export function renderDot(a: Analysis): string {
  const esc = (t: string) => t.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const pos = new Map(a.order.map((o) => [o.node.id, o.index]));
  const byFile = new Map<string, Ordered[]>();
  for (const o of a.order) if (o.node.code) byFile.set(o.node.file, [...(byFile.get(o.node.file) ?? []), o]);
  const out = ['digraph detangled {', '  rankdir=TB;', '  node [shape=box, fontname="Helvetica", fontsize=11];'];
  let k = 0;
  for (const [file, os] of byFile) {
    out.push(`  subgraph cluster_${k++} {`, `    label="${esc(file)}"; style=rounded; color=gray70;`);
    for (const o of os) out.push(`    n${o.index} [label="${o.index}. ${esc(label(o.node))}"${o.cycle ? ', color=magenta' : ''}];`);
    out.push('  }');
  }
  for (const o of a.order) {
    for (const [id, via] of o.node.deps) out.push(`  n${pos.get(id)} -> n${o.index} [label="${esc([...via].join(', '))}", fontsize=9];`);
  }
  out.push('}');
  return out.join('\n') + '\n';
}

export function renderMermaid(a: Analysis): string {
  const esc = (t: string) => t.replace(/"/g, '#quot;');
  const pos = new Map(a.order.map((o) => [o.node.id, o.index]));
  const byFile = new Map<string, Ordered[]>();
  for (const o of a.order) if (o.node.code) byFile.set(o.node.file, [...(byFile.get(o.node.file) ?? []), o]);
  const out = ['flowchart TD'];
  let k = 0;
  for (const [file, os] of byFile) {
    out.push(`  subgraph f${k++}["${esc(file)}"]`);
    for (const o of os) out.push(`    n${o.index}["${o.index}. ${esc(label(o.node))}"]`);
    out.push('  end');
  }
  for (const o of a.order) for (const [id] of o.node.deps) out.push(`  n${pos.get(id)} --> n${o.index}`);
  return out.join('\n') + '\n';
}
