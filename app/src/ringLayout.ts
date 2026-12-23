// The rings around an open graph: the unchanged code its change reaches (types.ts's Reach),
// grouped by folder and set on bands that follow the outline of the graph, each beside what
// it uses. Everything is in the graph's own layout units, and none of it moves the graph.
import type { GraphDetail } from "./detailLayout";
import type { Box } from "./mapGeometry";
import type { ReachPlace } from "./types";

interface Pt { x: number; y: number }

/** The places of one folder in one ring. */
export interface RingCluster extends Pt {
  id: string;
  ring: number;
  r: number;
  /** Outwards from the graph, for the label. */
  out: Pt;
  label: string;
  places: ReachPlace[];
}

export interface RingLink { from: Pt; to: Pt; ring: number }

export interface RingLayout {
  /** The edge of each ring, innermost first. */
  bands: string[];
  clusters: RingCluster[];
  bounds: Box;
}

/** The most folders one ring shows; the rest are gathered into one. */
const MAX_CLUSTERS = 12;

/** Convex hull, anticlockwise in the y-down frame the layout uses (Andrew's chain). */
function hullOf(points: Pt[]): Pt[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (list: Pt[]) => {
    const h: Pt[] = [];
    for (const p of list) {
      while (h.length > 1) {
        const [a, b] = [h[h.length - 2], h[h.length - 1]];
        if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break;
        h.pop();
      }
      h.push(p);
    }
    return h.slice(0, -1);
  };
  const hull = [...half(pts), ...half(pts.reverse())];
  return hull.length ? hull : pts.slice(0, 1);
}

/** The curve `d` outside a hull, as points a little apart, each with its way out. */
function offsetCurve(hull: Pt[], d: number, gap: number): (Pt & { out: Pt })[] {
  const out: (Pt & { out: Pt })[] = [];
  const n = hull.length;
  // The way out of each side. A lone point has none, and is walked round in full.
  const normal = (i: number): number => {
    const a = hull[i % n], b = hull[(i + 1) % n];
    return Math.atan2(-(b.x - a.x), b.y - a.y);
  };
  const push = (p: Pt, angle: number) => {
    const o = { x: Math.cos(angle), y: Math.sin(angle) };
    out.push({ x: p.x + o.x * d, y: p.y + o.y * d, out: o });
  };
  for (let i = 0; i < n; i++) {
    const before = n > 1 ? normal(i + n - 1) : 0;
    let turn = n > 1 ? normal(i) - before : 2 * Math.PI;
    while (turn < 0) turn += 2 * Math.PI;
    const steps = Math.max(1, Math.ceil((turn * d) / gap));
    for (let s = 0; s <= steps; s++) push(hull[i], before + (turn * s) / steps);
    if (n < 2) break;
    const a = hull[i], b = hull[(i + 1) % n];
    const along = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / gap);
    for (let s = 1; s < along; s++) push({ x: a.x + ((b.x - a.x) * s) / along, y: a.y + ((b.y - a.y) * s) / along }, normal(i));
  }
  return out;
}

const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
const mean = (pts: Pt[]): Pt => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });

/** Spreads circles along a closed line of `length` so that none overlap, each as near as
 *  it can be to where it wants to be: pushed apart a little at a time. */
function spread(items: { at: number; r: number }[], length: number, gap: number): void {
  if (items.length < 2) return;
  const need = items.reduce((s, c) => s + 2 * c.r + gap, 0);
  const squeeze = Math.min(1, length / need);
  items.sort((a, b) => a.at - b.at);
  for (let round = 0; round < 200; round++) {
    let moved = false;
    for (let i = 0; i < items.length; i++) {
      const a = items[i], b = items[(i + 1) % items.length];
      const apart = b.at - a.at + (i === items.length - 1 ? length : 0);
      const want = (a.r + b.r + gap) * squeeze;
      if (apart >= want - 1e-6) continue;
      a.at -= (want - apart) / 2;
      b.at += (want - apart) / 2;
      moved = true;
    }
    if (!moved) break;
  }
}

const cache = new WeakMap<GraphDetail, RingLayout | null>();

/** The rings of a graph, or null when nothing outside it was found. */
export function ringLayoutOf(detail: GraphDetail): RingLayout | null {
  if (!cache.has(detail)) cache.set(detail, layout(detail));
  return cache.get(detail)!;
}

function layout(detail: GraphDetail): RingLayout | null {
  const places = detail.graph.reach?.places;
  if (!places?.length || !detail.nodes.length) return null;
  const { bounds } = detail;
  const span = Math.max(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0);
  const hull = hullOf(detail.nodes);
  // How far the graph's own outline stands off its nodes.
  const coast = Math.max(detail.nodeRadius, Math.min(...detail.nodes.map((n) => n.x)) - bounds.x0);
  const step = Math.max(detail.nodeRadius * 3.5, span * 0.11);

  // Where each node or place is, for what uses it.
  const at = new Map<string, Pt>(detail.nodes.map((n) => [n.id, n]));
  const bands: string[] = [];
  const clusters: RingCluster[] = [];
  const box = { ...bounds };
  for (let ring = 1; ring <= Math.max(...places.map((p) => p.ring)); ring++) {
    const byFolder = new Map<string, ReachPlace[]>();
    for (const p of places) if (p.ring === ring) byFolder.set(folderOf(p.path), [...(byFolder.get(folderOf(p.path)) ?? []), p]);
    if (!byFolder.size) break;
    const folders = [...byFolder].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
    const shown = folders.length > MAX_CLUSTERS ? folders.slice(0, MAX_CLUSTERS - 1) : folders;
    const groups = shown.map(([dir, list]) => ({ key: dir, label: dir ? `${dir.split("/").slice(-2).join("/")}/` : "root", list }));
    const rest = folders.slice(shown.length);
    if (rest.length) groups.push({ key: "*", label: `${rest.length} more folders`, list: rest.flatMap(([, list]) => list) });

    const line = offsetCurve(hull, coast + step * (ring - 0.45), step / 8);
    const lengths = [0];
    for (let i = 1; i < line.length; i++) lengths.push(lengths[i - 1] + Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y));
    const length = lengths[line.length - 1] + Math.hypot(line[0].x - line[line.length - 1].x, line[0].y - line[line.length - 1].y);
    const items = groups.map((g) => {
      const near = g.list.flatMap((p) => p.uses).map((u) => at.get(u)).filter((p): p is Pt => !!p);
      const goal = near.length ? mean(near) : line[0];
      let best = 0;
      for (let i = 1; i < line.length; i++) {
        if (Math.hypot(line[i].x - goal.x, line[i].y - goal.y) < Math.hypot(line[best].x - goal.x, line[best].y - goal.y)) best = i;
      }
      return { g, at: lengths[best], r: step * Math.min(0.34, 0.13 + 0.05 * Math.sqrt(g.list.length)) };
    });
    spread(items, length, step * 0.12);
    for (const { g, at: s, r } of items) {
      const want = ((s % length) + length) % length;
      let i = lengths.findIndex((l) => l >= want);
      if (i < 0) i = 0;
      const c: RingCluster = { id: `${ring}:${g.key}`, ring, x: line[i].x, y: line[i].y, out: line[i].out, r, label: g.label, places: g.list };
      clusters.push(c);
      for (const p of g.list) at.set(p.id, c);
    }

    const edge = offsetCurve(hull, coast + step * ring, step / 8);
    bands.push(`${edge.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("")}Z`);
    for (const p of edge) {
      box.x0 = Math.min(box.x0, p.x); box.x1 = Math.max(box.x1, p.x);
      box.y0 = Math.min(box.y0, p.y); box.y1 = Math.max(box.y1, p.y);
    }
  }
  return { bands, clusters, bounds: box };
}

/** The places a node reaches, or every node of a region: itself outwards, ring by ring. Null
 *  when nothing in particular is selected, and then every place is as good as another. */
export function reachedFrom(detail: GraphDetail, nodeId: string | null | undefined): Set<string> | null {
  if (!nodeId) return null;
  const from = new Set([nodeId, ...detail.nodes.filter((n) => detail.graph.nodes[n.id]?.groupPath?.includes(nodeId)).map((n) => n.id)]);
  const reached = new Set<string>();
  // In ring order, as they are listed, so what a place uses is settled before it is.
  for (const p of detail.graph.reach?.places ?? []) if (p.uses.some((u) => (p.ring === 1 ? from : reached).has(u))) reached.add(p.id);
  return reached;
}

/** The way outwards from what is selected, one line for each pair it joins. */
export function ringLinks(detail: GraphDetail, rings: RingLayout, reached: Set<string>, nodeId: string): RingLink[] {
  const nodes = new Map(detail.nodes.map((n) => [n.id, n]));
  const clusterOf = new Map(rings.clusters.flatMap((c) => c.places.map((p) => [p.id, c] as const)));
  const links = new Map<string, RingLink>();
  for (const c of rings.clusters) {
    for (const p of c.places) {
      if (!reached.has(p.id)) continue;
      for (const u of p.uses) {
        const mine = u === nodeId || detail.graph.nodes[u]?.groupPath?.includes(nodeId);
        const from = c.ring === 1 ? (mine ? nodes.get(u) : undefined) : reached.has(u) ? clusterOf.get(u) : undefined;
        if (from) links.set(`${c.ring === 1 ? u : clusterOf.get(u)!.id}>${c.id}`, { from, to: c, ring: c.ring });
      }
    }
  }
  return [...links.values()];
}

/** The group of places under a point, with a little room around it for a finger. */
export function clusterAt(rings: RingLayout, x: number, y: number, slack: number): RingCluster | null {
  let best: RingCluster | null = null;
  let near = Infinity;
  for (const c of rings.clusters) {
    const d = Math.hypot(c.x - x, c.y - y);
    if (d <= c.r + slack && d < near) { near = d; best = c; }
  }
  return best;
}
