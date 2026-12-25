// The rings around an open graph: the unchanged code its change reaches (types.ts's Reach),
// grouped by folder. Each ring follows the outline of the graph and stands for the whole
// codebase: a folder colours as much of it as its reached files are of all the code files. The
// ring is shared out among its folders with room round each for its name, as near what it uses
// as the others allow. Everything is in the graph's own
// layout units, and none of it moves the graph.
import type { GraphDetail } from "./detailLayout";
import type { Box } from "./mapGeometry";
import type { ReachPlace } from "./types";

interface Pt { x: number; y: number }

/** The places of one folder in one ring, and the stretch of the ring that is theirs. `x` and `y` are its middle. */
export interface RingSlice extends Pt {
  id: string;
  ring: number;
  label: string;
  places: ReachPlace[];
  /** The coloured sector for so many of its files, in the middle of the stretch and to scale,
   *  but never narrower than `least`. In a graph that doesn't say how large the codebase is,
   *  the whole stretch. */
  sector: (files: number, least: number) => string;
  /** The way out through its middle. */
  ray: Ray;
  /** Corners of the stretch and of the gap inside it, for what is under a point. */
  shape: Pt[];
  bounds: Box;
  /** Along its middle from end to end, for the label. */
  spine: Pt[];
}

export interface RingTrack {
  id: string;
  /** The ring it leads to. */
  ring: number;
  d: string;
  /** How far it is from the one beside it. */
  apart: number;
}

export interface RingLayout {
  /** The ground between the graph and the first ring. */
  ground: string;
  /** Each ring in full, the whole codebase, and how far out it begins. */
  rings: { ring: number; d: string; inner: number }[];
  /** What the rings go round, and the room inside each for the tracks that lead to it. */
  hull: Pt[];
  gap: number;
  /** Whether the sectors are to scale. */
  scaled: boolean;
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
    let best = 0, least = Infinity;
    line.forEach((a, i) => {
      const b = line[(i + 1) % line.length], size = lengths[i + 1] - lengths[i];
      const t = size && Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / size ** 2));
      const off = Math.hypot(a.x + (b.x - a.x) * t - p.x, a.y + (b.y - a.y) * t - p.y);
      if (off < least) { least = off; best = lengths[i] + size * t; }
    });
    return best;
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

/** How many files some places are in. */
export const filesIn = (places: ReachPlace[]): number => new Set(places.map((p) => p.path)).size;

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
  const { places, files: codebase } = detail.graph.reach ?? {};
  if (!places?.length || !detail.nodes.length) return null;
  const { bounds } = detail;
  const span = Math.max(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0);
  const hull = hullOf(detail.nodes);
  // How far the graph's own outline stands off its nodes.
  const coast = Math.max(detail.nodeRadius, Math.min(...detail.nodes.map((n) => n.x)) - bounds.x0);
  const step = Math.max(detail.nodeRadius * 3.5, span * 0.11);
  const gap = step * 0.4;

  // Where each node or place is, for what uses it.
  const at = new Map<string, Pt>(detail.nodes.map((n) => [n.id, n]));
  const slices: RingSlice[] = [];
  const rings: RingLayout["rings"] = [];
  for (let ring = 1; ring <= Math.max(...places.map((p) => p.ring)); ring++) {
    const byFolder = new Map<string, ReachPlace[]>();
    for (const p of places) if (p.ring === ring) byFolder.set(folderOf(p.path), [...(byFolder.get(folderOf(p.path)) ?? []), p]);
    if (!byFolder.size) break;
    const folders = [...byFolder].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
    const shown = folders.length > MAX_SLICES ? folders.slice(0, MAX_SLICES - 1) : folders;
    const groups = shown.map(([dir, list]) => ({ key: dir, label: dir ? `${dir.split("/").slice(-2).join("/")}/` : "root", list }));
    const rest = folders.slice(shown.length);
    if (rest.length) groups.push({ key: "*", label: `${rest.length} more folders`, list: rest.flatMap(([, list]) => list) });

    const inner = coast + gap + (step + gap) * (ring - 1), middle = inner + step / 2, outer = inner + step;
    const curve = measured(raysOf(hull, middle, step / 8), middle);
    // A closed band has no ends to draw.
    const band = (a: number, b: number): string => {
      const rays = curve.between(a, b);
      const [far, near] = [rays.map((r) => along(r, outer)), rays.map((r) => along(r, inner)).reverse()];
      return b - a < curve.length * 0.9999 ? `${lineOf([...far, ...near])}Z` : `${lineOf(far)}Z${lineOf(near)}Z`;
    };
    rings.push({ ring, d: band(0, curve.length), inner });
    const share = (files: number) => (codebase ? (curve.length * files) / codebase : 0);
    const grey = curve.length - groups.reduce((sum, g) => sum + share(filesIn(g.list)), 0);
    // What the sectors leave is shared by the root, so that one large folder doesn't leave the
    // others no room.
    const total = groups.reduce((sum, g) => sum + Math.sqrt(g.list.length), 0);
    const items = groups.map((g) => {
      const near = g.list.flatMap((p) => p.uses).map((u) => at.get(u)).filter((p): p is Pt => !!p);
      return { g, goal: near.length ? curve.nearest(mean(near)) : 0, size: share(filesIn(g.list)) + (grey * Math.sqrt(g.list.length)) / total };
    });
    let start = arrange(items, curve.length);
    for (const { g, size } of items) {
      const rays = curve.between(start, start + size), centre = start + size / 2, ray = curve.at(centre);
      const shape = [...rays.map((r) => along(r, outer)), ...rays.map((r) => along(r, inner - gap)).reverse()];
      const slice: RingSlice = {
        id: `${ring}:${g.key}`, ring, label: g.label, places: g.list,
        sector: (files, least) => {
          if (!codebase) return band(start, start + size);
          const half = Math.min(size, Math.max(share(files), least)) / 2;
          return band(centre - half, centre + half);
        },
        ...along(ray, middle), ray,
        shape, bounds: boxOf(shape), spine: rays.map((r) => along(r, middle)),
      };
      slices.push(slice);
      for (const p of g.list) at.set(p.id, slice);
      start += size;
    }
  }
  const boxes = [bounds, ...slices.map((s) => s.bounds)];
  return {
    ground: `${lineOf(raysOf(hull, coast, step / 8).map((r) => along(r, coast)))}Z`,
    rings, hull, gap,
    scaled: !!codebase,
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

/** How far apart two tracks are at most, as a share of the gap they run in. */
const LANE = 0.25;

/** The way outwards from what is selected, laid like tram tracks: straight out of a node or
 *  sector, round in the gap inside the next ring, and straight into each sector it leads to.
 *  One track for each start, in a lane of its own wherever it would run over another. */
export function ringTracks(detail: GraphDetail, layout: RingLayout, reached: Set<string>, nodeId: string): RingTrack[] {
  const nodes = new Map(detail.nodes.map((n) => [n.id, n]));
  const sliceOf = new Map(layout.slices.flatMap((c) => c.places.map((p) => [p.id, c] as const)));
  const tracks: RingTrack[] = [];
  for (const { ring, inner } of layout.rings) {
    const gap = layout.gap, base = inner - gap;
    const starts = new Map<string, { from: Pt; to: Set<RingSlice> }>();
    for (const c of layout.slices) {
      if (c.ring !== ring) continue;
      for (const p of c.places) {
        if (!reached.has(p.id)) continue;
        for (const u of p.uses) {
          const mine = u === nodeId || detail.graph.nodes[u]?.groupPath?.includes(nodeId);
          const slice = ring > 1 && reached.has(u) ? sliceOf.get(u) : undefined;
          const from = ring === 1 ? (mine ? nodes.get(u) : undefined) : slice && along(slice.ray, base);
          if (!from) continue;
          const key = slice?.id ?? u;
          starts.set(key, { from, to: (starts.get(key)?.to ?? new Set()).add(c) });
        }
      }
    }
    if (!starts.size) continue;

    // How far each goes either way round, by the middle of the gap.
    const curveAt = (d: number) => measured(raysOf(layout.hull, d, gap / 3), d);
    const middle = curveAt(base + gap / 2);
    const turn = (length: number, a: number, b: number) => {
      const off = (((b - a) % length) + length) % length;
      return off > length / 2 ? off - length : off;
    };
    const runs = [...starts].map(([key, { from, to }]) => {
      const at = middle.nearest(from);
      const turns = [...to].map((c) => turn(middle.length, at, middle.nearest(along(c.ray, base + gap / 2))));
      return { key, from, to: [...to], a: at + Math.min(0, ...turns), b: at + Math.max(0, ...turns), lane: 0 };
    }).sort((x, y) => (x.b - x.a) - (y.b - y.a) || (x.key < y.key ? -1 : 1));
    const lanes: { a: number; b: number }[][] = [];
    const clash = (x: { a: number; b: number }, y: { a: number; b: number }) =>
      [-1, 0, 1].some((k) => x.a - gap < y.b + k * middle.length && y.a + k * middle.length < x.b + gap);
    for (const run of runs) {
      const free = lanes.findIndex((lane) => !lane.some((other) => clash(run, other)));
      run.lane = free < 0 ? lanes.push([]) - 1 : free;
      lanes[run.lane].push(run);
    }

    const apart = Math.min(gap * LANE, gap / (lanes.length + 1));
    const curves = lanes.map((_, i) => curveAt(base + gap / 2 + (i - (lanes.length - 1) / 2) * apart));
    const xy = (p: Pt) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    for (const run of runs) {
      const d = base + gap / 2 + (run.lane - (lanes.length - 1) / 2) * apart;
      const curve = curves[run.lane];
      const point = (s: number) => along(curve.at(s), d);
      const start = curve.nearest(run.from);
      tracks.push({
        id: `${ring}:${run.key}`, ring, apart,
        d: run.to.map((c) => {
          const end = along(c.ray, inner);
          const by = turn(curve.length, start, curve.nearest(along(c.ray, d)));
          const way = Math.sign(by), bend = Math.min(gap * 0.6, Math.abs(by) / 2);
          const stop = start + by;
          const [lo, hi] = [start + way * bend, stop - way * bend].sort((p, q) => p - q);
          const round = hi > lo ? curve.between(lo, hi).map((r) => along(r, d)) : [point(lo)];
          if (way < 0) round.reverse();
          // From inside the graph straight to its edge; the bend is the gap's own.
          const edge = along(curve.at(start), base);
          return `M${xy(run.from)}L${xy(edge)}Q${xy(point(start))} ${round.map(xy).join("L")}Q${xy(point(stop))} ${xy(end)}`;
        }).join(""),
      });
    }
  }
  return tracks;
}

/** The slice whose stretch of a ring is under a point. */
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
