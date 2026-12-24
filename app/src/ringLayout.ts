// The rings around an open graph: the unchanged code its change reaches (types.ts's Reach),
// grouped by folder. Each ring follows the outline of the graph and is cut into slices, one for
// each folder, as near what it uses as the others allow. Everything is in the graph's own
// layout units, and none of it moves the graph.
import type { GraphDetail } from "./detailLayout";
import type { Box } from "./mapGeometry";
import type { ReachPlace } from "./types";

interface Pt { x: number; y: number }

/** The places of one folder in one ring: a slice of it. `x` and `y` are its middle. */
export interface RingSlice extends Pt {
  id: string;
  ring: number;
  label: string;
  places: ReachPlace[];
  d: string;
  /** Its corners, for what is under a point. */
  shape: Pt[];
  bounds: Box;
  /** Along its middle from end to end, for the label. */
  spine: Pt[];
}

export interface RingLink { from: Pt; to: Pt; ring: number }

export interface RingLayout {
  /** The ground between the graph and the first ring. */
  ground: string;
  slices: RingSlice[];
  bounds: Box;
}

/** The most folders one ring shows; the rest are gathered into one. */
const MAX_SLICES = 12;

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

/** A point of a hull and a way out of it: `d` along that is on the curve `d` outside. */
interface Ray { from: Pt; out: Pt }

const along = ({ from, out }: Ray, d: number): Pt => ({ x: from.x + out.x * d, y: from.y + out.y * d });

/** Once round a hull, in rays that are at most `gap` apart at the distance `d`. */
function raysOf(hull: Pt[], d: number, gap: number): Ray[] {
  const rays: Ray[] = [];
  const n = hull.length;
  // The way out of each side. A lone point has none, and is walked round in full.
  const normal = (i: number): number => {
    const a = hull[i % n], b = hull[(i + 1) % n];
    return Math.atan2(-(b.x - a.x), b.y - a.y);
  };
  const push = (from: Pt, angle: number) => rays.push({ from, out: { x: Math.cos(angle), y: Math.sin(angle) } });
  for (let i = 0; i < n; i++) {
    const before = n > 1 ? normal(i + n - 1) : 0;
    let turn = n > 1 ? normal(i) - before : 2 * Math.PI;
    while (turn < 0) turn += 2 * Math.PI;
    const steps = Math.max(1, Math.ceil((turn * d) / gap));
    for (let s = 0; s <= steps; s++) push(hull[i], before + (turn * s) / steps);
    if (n < 2) break;
    const a = hull[i], b = hull[(i + 1) % n];
    const parts = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / gap);
    for (let s = 1; s < parts; s++) push({ x: a.x + ((b.x - a.x) * s) / parts, y: a.y + ((b.y - a.y) * s) / parts }, normal(i));
  }
  return rays;
}

/** Those rays by how far along they are on the curve they make at the distance `d`. */
function measured(rays: Ray[], d: number) {
  const line = rays.map((r) => along(r, d));
  const lengths = [0];
  for (let i = 1; i <= line.length; i++) {
    const p = line[i - 1], q = line[i % line.length];
    lengths.push(lengths[i - 1] + Math.hypot(q.x - p.x, q.y - p.y));
  }
  const length = lengths[line.length];
  const at = (s: number): Ray => {
    const want = ((s % length) + length) % length;
    let i = 1;
    while (i < line.length && lengths[i] < want) i++;
    const p = rays[i - 1], q = rays[i % rays.length];
    const t = (want - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1);
    const mix = (u: Pt, v: Pt): Pt => ({ x: u.x + (v.x - u.x) * t, y: u.y + (v.y - u.y) * t });
    const out = mix(p.out, q.out);
    const size = Math.hypot(out.x, out.y) || 1;
    return { from: mix(p.from, q.from), out: { x: out.x / size, y: out.y / size } };
  };
  const between = (a: number, b: number): Ray[] => {
    const inside: Ray[] = [];
    for (let turn = Math.floor(a / length); turn * length < b; turn++) {
      rays.forEach((r, i) => { const s = turn * length + lengths[i]; if (s > a && s < b) inside.push(r); });
    }
    return [at(a), ...inside, at(b)];
  };
  /** How far along the curve comes nearest to a point. */
  const nearest = (p: Pt): number => {
    let best = 0;
    line.forEach((q, i) => { if (Math.hypot(q.x - p.x, q.y - p.y) < Math.hypot(line[best].x - p.x, line[best].y - p.y)) best = i; });
    return lengths[best];
  };
  return { length, at, between, nearest };
}

const lineOf = (pts: Pt[]) => pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("");

function boxOf(pts: Pt[]): Box {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const p of pts) {
    box.x0 = Math.min(box.x0, p.x); box.x1 = Math.max(box.x1, p.x);
    box.y0 = Math.min(box.y0, p.y); box.y1 = Math.max(box.y1, p.y);
  }
  return box;
}

const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
const mean = (pts: Pt[]): Pt => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });

/** Lays slices end to end round a closed line of `length`: in the order of where they want to
 *  be, turned as one to where that is least far off. Returns where the first begins. */
function arrange(items: { goal: number; size: number }[], length: number): number {
  items.sort((a, b) => a.goal - b.goal);
  let start = 0, sin = 0, cos = 0;
  for (const { goal, size } of items) {
    const off = ((goal - (start + size / 2)) / length) * 2 * Math.PI;
    sin += Math.sin(off);
    cos += Math.cos(off);
    start += size;
  }
  return (Math.atan2(sin, cos) / (2 * Math.PI)) * length;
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
  const slices: RingSlice[] = [];
  for (let ring = 1; ring <= Math.max(...places.map((p) => p.ring)); ring++) {
    const byFolder = new Map<string, ReachPlace[]>();
    for (const p of places) if (p.ring === ring) byFolder.set(folderOf(p.path), [...(byFolder.get(folderOf(p.path)) ?? []), p]);
    if (!byFolder.size) break;
    const folders = [...byFolder].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
    const shown = folders.length > MAX_SLICES ? folders.slice(0, MAX_SLICES - 1) : folders;
    const groups = shown.map(([dir, list]) => ({ key: dir, label: dir ? `${dir.split("/").slice(-2).join("/")}/` : "root", list }));
    const rest = folders.slice(shown.length);
    if (rest.length) groups.push({ key: "*", label: `${rest.length} more folders`, list: rest.flatMap(([, list]) => list) });

    const inner = coast + step * (ring - 1), middle = inner + step / 2, outer = inner + step;
    const curve = measured(raysOf(hull, middle, step / 8), middle);
    // By the root, so that one large folder doesn't leave the others as slivers.
    const total = groups.reduce((sum, g) => sum + Math.sqrt(g.list.length), 0);
    const items = groups.map((g) => {
      const near = g.list.flatMap((p) => p.uses).map((u) => at.get(u)).filter((p): p is Pt => !!p);
      return { g, goal: near.length ? curve.nearest(mean(near)) : 0, size: (curve.length * Math.sqrt(g.list.length)) / total };
    });
    let start = arrange(items, curve.length);
    for (const { g, size } of items) {
      const rays = curve.between(start, start + size);
      const [far, near] = [rays.map((r) => along(r, outer)), rays.map((r) => along(r, inner)).reverse()];
      // Alone it is the whole ring, with no ends to draw.
      const d = items.length > 1 ? `${lineOf([...far, ...near])}Z` : `${lineOf(far)}Z${lineOf(near)}Z`;
      const slice: RingSlice = {
        id: `${ring}:${g.key}`, ring, label: g.label, places: g.list, d,
        ...along(curve.at(start + size / 2), middle),
        shape: [...far, ...near], bounds: boxOf(far.concat(near)), spine: rays.map((r) => along(r, middle)),
      };
      slices.push(slice);
      for (const p of g.list) at.set(p.id, slice);
      start += size;
    }
  }
  const boxes = [bounds, ...slices.map((s) => s.bounds)];
  return {
    ground: `${lineOf(raysOf(hull, coast, step / 8).map((r) => along(r, coast)))}Z`,
    slices,
    bounds: boxOf(boxes.flatMap((b) => [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y1 }])),
  };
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
  const sliceOf = new Map(rings.slices.flatMap((c) => c.places.map((p) => [p.id, c] as const)));
  const links = new Map<string, RingLink>();
  for (const c of rings.slices) {
    for (const p of c.places) {
      if (!reached.has(p.id)) continue;
      for (const u of p.uses) {
        const mine = u === nodeId || detail.graph.nodes[u]?.groupPath?.includes(nodeId);
        const from = c.ring === 1 ? (mine ? nodes.get(u) : undefined) : reached.has(u) ? sliceOf.get(u) : undefined;
        if (from) links.set(`${c.ring === 1 ? u : sliceOf.get(u)!.id}>${c.id}`, { from, to: c, ring: c.ring });
      }
    }
  }
  return [...links.values()];
}

/** The slice under a point. */
export function sliceAt(rings: RingLayout, x: number, y: number): RingSlice | null {
  return rings.slices.find(({ bounds: b, shape }) => {
    if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) return false;
    let inside = false;
    for (let i = 0, j = shape.length - 1; i < shape.length; j = i++) {
      const p = shape[i], q = shape[j];
      if (p.y > y !== q.y > y && x < ((q.x - p.x) * (y - p.y)) / (q.y - p.y) + p.x) inside = !inside;
    }
    return inside;
  }) ?? null;
}
