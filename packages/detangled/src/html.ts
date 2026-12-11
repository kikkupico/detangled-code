import type { Analysis } from './graph.js';
import type { Range } from './git.js';
import { label, slicesOf, summary, where, type Slice } from './render.js';

/** One node as the page sees it. */
interface PageNode {
  i: number;
  kind: string;
  name: string;
  file: string;
  where: string;
  gone: boolean;
  add: number;
  del: number;
  test: boolean;
  code: boolean;
  cycle: number | null;
  deps: { i: number; via: string[] }[];
  slices: Slice[];
}

interface PageData {
  summary: string;
  stats: Analysis['stats'];
  nodes: PageNode[];
}

/**
 * A self-contained HTML page: dependency graph, stats and the reading order with each
 * node's diff slice. It loads nothing from the network, so it works offline and as a CI
 * artifact.
 */
export function renderHtml(a: Analysis, range: Range): string {
  const pos = new Map(a.order.map((o) => [o.node.id, o.index]));
  const printed = new Set<string>();
  const data: PageData = {
    summary: summary(a, range),
    stats: a.stats,
    nodes: a.order.map((o) => {
      const n = o.node;
      const full = label(n);
      const kind = !n.code ? 'file' : n.kind === 'module' ? 'module' : n.kind === 'block' ? 'test' : n.kind;
      const name = !n.code ? n.file.split('/').pop()! : n.kind === 'module' ? 'module-level' : n.kind === 'block' ? full : n.symbol;
      return {
        i: o.index, kind, name, file: n.file, where: where(n),
        gone: !n.headRange && !!n.baseRange, add: n.added, del: n.removed, test: n.test, code: n.code,
        cycle: o.cycle ?? null,
        deps: [...n.deps.entries()].map(([id, via]) => ({ i: pos.get(id)!, via: [...via] })).sort((x, y) => x.i - y.i),
        slices: slicesOf(a, o, printed),
      };
    }),
  };
  // `<` escaped so no file content can close the script element.
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  const title = esc(`detangled · ${range.label}`);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${CSS}</style>
</head>
<body>
<header class="band"><div class="wrap">
<h1>${esc(range.label)}</h1>
<p class="lede">${esc(data.summary.slice(range.label.length).trim())}</p>
</div></header>
<main class="band"><div class="wrap">
<section class="main">
<div><div class="fig" id="fig"><svg id="svg" role="img" aria-label="Dependency graph of changed declarations"></svg></div><div class="iso" id="iso"></div></div>
<aside id="side"></aside>
</section>
<section class="ledger">
<div class="lhead"><h2>Reading order</h2><button class="btn" id="all" type="button">Expand all diffs</button></div>
<div id="list"></div>
</section>
</div></main>
<footer class="band"><div class="wrap">
<p>Each declaration sits one column after the deepest thing it depends on. Solid boxes are code, dashed boxes are tests, red boxes were deleted, purple boxes are in a cycle. Edges are syntactic: detangled links a declaration to another when one of its changed lines names it.</p>
</div></footer>
<script type="application/json" id="detangled-data">${json}</script>
<script>(${client.toString()})(JSON.parse(document.getElementById('detangled-data').textContent));</script>
</body>
</html>
`;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const CSS = `
:root{color-scheme:light dark;--bg:light-dark(#fff,#0d1416);--ink:light-dark(#14161a,#e6ecec);--mut:light-dark(#5b6268,#93a1a3);--rule:light-dark(#dfe2e3,#24312f);--teal:light-dark(#0b5d63,#4fb3b0);--tint:light-dark(#eef5f5,#13231f);--panel:light-dark(#f7f8f8,#111b1c);--add:light-dark(#1f6f43,#6fd39b);--addbg:light-dark(#e9f6ee,#10261b);--del:light-dark(#a3322b,#f08a80);--delbg:light-dark(#fbecea,#2a1513);--cyc:light-dark(#7a2e8f,#d29be3)}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-x:clip}
.band{padding:clamp(20px,3vw,44px) max(5vw,16px)}
main.band{padding-top:clamp(16px,2vw,28px)}
.wrap{max-width:1240px;margin:0 auto}
h1,.num{font-weight:600}
h1{font-size:clamp(28px,4vw,44px);line-height:1.08;letter-spacing:-.02em;margin:0 0 8px;overflow-wrap:anywhere}
.lede{margin:0;color:var(--mut)}
header{border-bottom:3px solid var(--ink)}
.main{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:28px}
.fig{position:relative;min-height:200px;border-top:1px solid var(--ink)}
.fig>svg{position:absolute;inset:0;width:100%;height:100%}
.empty{position:absolute;inset:0;display:grid;place-items:center;color:var(--mut);font-size:14px;text-align:center;padding:16px}
svg text{font:13px system-ui,sans-serif;fill:var(--ink)}
svg .n rect{fill:var(--bg);stroke:var(--teal);stroke-width:1.4}
svg .n.t rect{stroke:var(--mut);stroke-dasharray:3 3}
svg .n.g rect{stroke:var(--del)}
svg .n.c rect{stroke:var(--cyc)}
svg .n{cursor:pointer}
svg .n:hover rect,svg .n.on rect{fill:var(--tint);stroke-width:2.4}
svg .n:focus-visible{outline:none}
svg .n:focus-visible rect{stroke-width:3}
svg .n .ix{font-weight:600;fill:var(--teal)}
svg path.e{fill:none;stroke:var(--teal);stroke-opacity:.5;stroke-width:1.3}
svg path.e.on{stroke-opacity:1;stroke-width:2.4}
.iso{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:12px 0 0;font-size:13px;color:var(--mut)}
.iso button{all:unset;cursor:pointer;font:500 12px system-ui,sans-serif;border:1px dashed var(--mut);border-radius:3px;padding:2px 7px;color:var(--ink)}
.iso button:hover,.iso button:focus-visible{background:var(--tint);border-color:var(--teal)}
aside{border-top:1px solid var(--ink)}
.stat{display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px solid var(--rule);padding:9px 0}
.stat span{color:var(--mut);font-size:14px}
.stat .num{font-size:28px;line-height:1}
.share{height:8px;background:var(--rule);margin:14px 0 6px}
.share i{display:block;height:100%;background:var(--teal)}
.note{font-size:14px;color:var(--mut);margin:6px 0 0}
.ledger{margin-top:34px}
.lhead{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;border-bottom:1px solid var(--ink);padding-bottom:8px}
.lhead h2{margin:0;font-size:18px;font-weight:600}
.btn{all:unset;cursor:pointer;font-size:14px;font-weight:500;border:1px solid var(--rule);padding:9px 14px;border-radius:4px;color:var(--teal)}
.btn:hover{background:var(--tint)}
.btn:focus-visible{outline:2px solid var(--teal)}
.row{display:grid;grid-template-columns:3.2em minmax(0,1fr) auto;gap:4px 14px;padding:10px 4px;border-bottom:1px solid var(--rule);cursor:pointer;scroll-margin-top:16px}
.row:hover{background:var(--panel)}
.row.on{background:var(--tint)}
.row:focus-visible{outline:2px solid var(--teal);outline-offset:-2px}
.row .num{font-size:24px;line-height:1.1;text-align:right;color:var(--teal)}
.row.t .num{color:var(--mut)}
.sym{font-weight:600;overflow-wrap:anywhere}
.kind{font-weight:400;color:var(--mut);font-size:14px;margin-right:6px}
.cyc{font-weight:500;color:var(--cyc);font-size:13px;margin-left:6px}
.loc{font:12.5px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--mut);overflow-wrap:anywhere}
.dl{font-size:13.5px;color:var(--mut);margin-top:2px}
.dl a{color:var(--teal);text-decoration:none;border-bottom:1px solid currentColor}
.ch{font:13px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;text-align:right}
.ch .a{color:var(--add)}
.ch .d{color:var(--del);margin-left:6px}
.slice{grid-column:1/-1;margin:6px 0 4px;cursor:auto}
.slice pre{margin:0;padding:10px 0;background:var(--panel);border:1px solid var(--rule);border-radius:4px;font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-x:auto}
.slice pre span{display:block;padding:0 12px;white-space:pre;min-width:max-content}
.slice .p{background:var(--addbg);color:var(--add)}
.slice .m{background:var(--delbg);color:var(--del)}
.slice .h{color:var(--teal)}
.slice .none{color:var(--mut)}
.sep{padding:18px 4px 6px;font-size:14px;color:var(--mut);border-bottom:1px solid var(--rule)}
footer{border-top:1px solid var(--rule);color:var(--mut);font-size:14px}
footer p{max-width:80ch;margin:0}
@media(max-width:900px){.main{grid-template-columns:minmax(0,1fr)}}
@media(max-width:600px){.row{grid-template-columns:2.4em minmax(0,1fr)}.ch{grid-column:2;text-align:left}.row .num{font-size:20px}}
@media(prefers-reduced-motion:no-preference){.row.flash{animation:fl 1.2s ease-out}@keyframes fl{from{background:color-mix(in srgb,var(--teal) 25%,transparent)}}}
@media print{.fig,.iso,.btn{display:none}}
`;

/**
 * Runs in the browser. Serialized with toString(), so it must not reference anything
 * outside its own body.
 */
function client(data: PageData): void {
  const $ = (id: string) => document.getElementById(id)!;
  const esc = (s: string | number) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  const nodes = data.nodes;
  const byI = new Map(nodes.map((n) => [n.i, n]));
  let sel: number | null = null;
  let open = new Set<number>();

  // Layout: column = 1 + deepest dependency outside the node's own cycle.
  const code = nodes.filter((n) => n.code);
  const used = new Set<number>();
  for (const n of code) for (const d of n.deps) used.add(d.i);
  const depth = new Map<number, number>();
  for (const n of code) {
    const outer = n.deps.filter((d) => !(n.cycle !== null && byI.get(d.i)?.cycle === n.cycle));
    depth.set(n.i, outer.length ? 1 + Math.max(...outer.map((d) => depth.get(d.i) ?? 0)) : 0);
  }
  const linked = code.filter((n) => n.deps.length || used.has(n.i));
  const iso = code.filter((n) => !n.deps.length && !used.has(n.i));
  const colsRaw: PageNode[][] = [];
  for (const n of linked) (colsRaw[depth.get(n.i)!] ??= []).push(n);
  const cols = colsRaw.filter(Boolean);

  function draw(): void {
    const s = $('svg'), fig = $('fig'), W = fig.clientWidth;
    if (!cols.length) {
      fig.style.height = '200px';
      s.innerHTML = '';
      if (!fig.querySelector('.empty')) fig.insertAdjacentHTML('beforeend', '<div class="empty">No dependencies between the changed declarations.</div>');
      return;
    }
    const vert = W < 520, bh = 28, gap = 10;
    const per = 2;
    const H = vert
      ? 16 + cols.reduce((a, c) => a + Math.ceil(c.length / per) * (bh + gap) + 34, 0)
      : Math.max(200, Math.max(...cols.map((c) => c.length)) * (bh + gap) + 40);
    fig.style.height = H + 'px';
    const pos = new Map<number, { x: number; y: number; w: number }>();
    if (vert) {
      let y = 16;
      const cw = (W - 12) / per;
      for (const c of cols) {
        c.forEach((n, k) => pos.set(n.i, { x: 4 + (k % per) * (cw + 4), y: y + Math.floor(k / per) * (bh + gap), w: cw - 4 }));
        y += Math.ceil(c.length / per) * (bh + gap) + 34;
      }
    } else {
      const cg = 36, cw = (W - cg * (cols.length - 1)) / cols.length;
      cols.forEach((c, ci) => {
        const top = (H - c.length * (bh + gap) + gap) / 2;
        c.forEach((n, k) => pos.set(n.i, { x: ci * (cw + cg), y: top + k * (bh + gap), w: cw }));
      });
    }
    let edges = '', boxes = '';
    for (const c of cols) for (const n of c) {
      const b = pos.get(n.i)!;
      for (const d of n.deps) {
        const a = pos.get(d.i);
        if (!a) continue;
        const on = sel === n.i || sel === d.i ? ' on' : '';
        if (vert) {
          const x1 = a.x + a.w / 2, y1 = a.y + bh, x2 = b.x + b.w / 2, y2 = b.y, m = (y1 + y2) / 2;
          edges += `<path class="e${on}" d="M${x1},${y1} C${x1},${m} ${x2},${m} ${x2},${y2}"/>`;
        } else {
          const x1 = a.x + a.w, y1 = a.y + bh / 2, x2 = b.x, y2 = b.y + bh / 2, m = (x1 + x2) / 2;
          edges += `<path class="e${on}" d="M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2}"/>`;
        }
      }
      const ix = String(n.i);
      const room = Math.max(3, Math.floor((b.w - 24 - ix.length * 8) / 7.1));
      // Graph labels drop test nesting and the class name of a member; the list keeps both.
      let t = n.name.replace(/^.*› /, '');
      if (!n.test) t = t.replace(/^[\w$]+\.(?=[#\w$])/, '.');
      if (t.length > room) t = t.slice(0, room - 1) + '…';
      const cls = (n.test ? ' t' : '') + (n.gone ? ' g' : '') + (n.cycle !== null ? ' c' : '') + (sel === n.i ? ' on' : '');
      boxes += `<g class="n${cls}" data-i="${n.i}" tabindex="0"><title>${esc(n.i + ' ' + n.name)}</title>`
        + `<rect x="${b.x + 0.7}" y="${b.y}" width="${b.w - 1.4}" height="${bh}" rx="3"/>`
        + `<text x="${b.x + 8}" y="${b.y + 18.5}"><tspan class="ix">${ix}</tspan> ${esc(t)}</text></g>`;
    }
    s.innerHTML = edges + boxes;
  }

  function side(): void {
    const st = data.stats;
    const linkedShare = st.nodes ? Math.round((st.nodes - st.isolated) / st.nodes * 100) : 0;
    const other = nodes.length - code.length;
    const rows: [string, string | number][] = [
      ['Changed declarations', st.nodes], ['Dependency edges', st.edges], ['Longest chain', st.longestChain],
      ['Isolated', st.isolated], ['Cycles', st.cycles], ['Files', st.files],
    ];
    if (other) rows.push(['Non-code files', other]);
    const note = !st.nodes ? 'No code changes to order.'
      : st.isolated / st.nodes > 0.6 ? 'Mostly isolated: the order adds little for this change.'
      : `${linkedShare}% of changes are linked to another.`;
    $('side').innerHTML = rows.map(([k, v]) => `<div class="stat"><span>${k}</span><b class="num">${v}</b></div>`).join('')
      + `<div class="share"><i style="width:${linkedShare}%"></i></div><p class="note">${note}</p>`;
  }

  function sliceHtml(n: PageNode): string {
    const body = n.slices.length
      ? n.slices.map((sl) => [sl.header, ...sl.lines].map((l, k) => `<span class="${k === 0 ? 'h' : l[0] === '+' ? 'p' : l[0] === '-' ? 'm' : ''}">${esc(l) || ' '}</span>`).join('')).join('')
      : '<span class="none">No lines of its own: they are shown with an earlier change.</span>';
    return `<div class="slice"><pre>${body}</pre></div>`;
  }

  function list(): void {
    let html = '', sep = false;
    for (const n of nodes) {
      if (!n.code && !sep) { html += '<div class="sep">Not analyzed (non-code or binary), not ordered</div>'; sep = true; }
      const deps = n.deps.length
        ? `<div class="dl">uses ${n.deps.map((d) => `<a href="#r-${d.i}" data-go="${d.i}">${d.i} ${esc(byI.get(d.i)?.name ?? '')}</a>`).join(', ')}</div>` : '';
      html += `<div class="row${n.test ? ' t' : ''}${sel === n.i ? ' on' : ''}" id="r-${n.i}" data-i="${n.i}" tabindex="0" aria-expanded="${open.has(n.i)}">`
        + `<div class="num">${n.i}</div>`
        + `<div><div class="sym"><span class="kind">${esc(n.kind)}</span>${esc(n.name)}${n.cycle !== null ? `<span class="cyc">cycle ${n.cycle}</span>` : ''}</div>`
        + `<div class="loc">${esc(n.where)}</div>${deps}</div>`
        + `<div class="ch">${n.add ? `<span class="a">+${n.add}</span>` : ''}${n.del ? `<span class="d">−${n.del}</span>` : ''}</div>`
        + (open.has(n.i) ? sliceHtml(n) : '') + '</div>';
    }
    $('list').innerHTML = html;
    $('all').textContent = open.size >= nodes.length ? 'Collapse all diffs' : 'Expand all diffs';
  }

  function choose(i: number): void {
    sel = i;
    open.add(i);
    draw();
    list();
    const r = $('r-' + i);
    r.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    r.classList.add('flash');
  }

  const target = (e: Event, sel: string) => (e.target as Element).closest<HTMLElement>(sel);
  $('svg').addEventListener('click', (e) => { const g = target(e, '.n'); if (g) choose(+g.dataset.i!); });
  $('svg').addEventListener('keydown', (e) => {
    const g = target(e, '.n');
    if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); choose(+g.dataset.i!); }
  });
  $('iso').addEventListener('click', (e) => { const b = target(e, 'button'); if (b) choose(+b.dataset.i!); });
  $('list').addEventListener('click', (e) => {
    const go = target(e, '[data-go]');
    if (go) { e.preventDefault(); choose(+go.dataset.go!); return; }
    if (target(e, '.slice')) return;
    const r = target(e, '.row');
    if (!r) return;
    const i = +r.dataset.i!;
    if (open.has(i)) { open.delete(i); if (sel === i) sel = null; } else { open.add(i); sel = i; }
    draw();
    list();
    $('r-' + i).focus();
  });
  $('list').addEventListener('keydown', (e) => {
    const r = target(e, '.row');
    if (r && e.target === r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); r.click(); }
  });
  $('all').addEventListener('click', () => {
    open = open.size >= nodes.length ? new Set() : new Set(nodes.map((n) => n.i));
    list();
  });

  $('iso').innerHTML = iso.length
    ? '<span>Isolated:</span>' + iso.map((n) => `<button type="button" data-i="${n.i}" title="${esc(n.name)}">${n.i}</button>`).join('') : '';
  side();
  list();
  draw();
  const ro = new ResizeObserver(() => draw());
  ro.observe($('fig').parentElement!);
}
