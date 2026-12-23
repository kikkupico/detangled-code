// One graph's terrain on the map: its outline, then its groups, then its nodes, each
// fading in as the camera gets close enough for it to mean something. Split out of
// MapView.tsx — it is the whole of what a graph looks like from the air, and nothing in
// it needs to know about the camera beyond the scale it is handed.
import { memo, useId, useMemo } from "react";
import { inView, LAND_TINT, LIBRARY_LABEL, localView, overlaps, sameBox, type Box, type Frame } from "./mapGeometry";
import { nodeInteriorFrom } from "./perf";

/** How much of its width a road keeps at the end it arrives at, against the end it leaves
 *  from. The map's own edges taper (edgeRender.ts's WASH_END), and they taper the same way
 *  round — wide at the parent, narrow at the child — so a link between two regions and a
 *  link between two nodes now say which way they run in the same currency, and flying from
 *  one altitude to the other doesn't change the reading. Rather more taper than the edges
 *  take: a road is short and thick, and half a width lost over that span is a difference
 *  you have to go looking for. */
const ROAD_END = 0.42;

/** The rim a graph, region or node draws under the pointer — translucent rather than the
 *  full ink of a selection's border, so the hover reads as a lighter claim than a
 *  selection's: it only lasts as long as the pointer stays, where the elevation lift
 *  (see the amb-elevation-1 classes) is doing most of the work of saying "this one". */
const HOVER_STROKE = "rgba(0, 0, 0, 0.3)";

type Pt4 = readonly [Pt, Pt, Pt, Pt];
interface Pt { x: number; y: number }

const lerp = (p: Pt, q: Pt, t: number): Pt => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });

/** A cubic cut at `t` into the two cubics that draw the same curve — de Casteljau, the
 *  same construction the two coloured halves are split by, given a parameter. */
function splitCubic(c: Pt4, t: number): [Pt4, Pt4] {
  const d = lerp(c[0], c[1], t);
  const e = lerp(c[1], c[2], t);
  const f = lerp(c[2], c[3], t);
  const g = lerp(d, e, t);
  const h = lerp(e, f, t);
  const m = lerp(g, h, t);
  return [[c[0], d, g, m], [m, h, f, c[3]]];
}

const cubicPath = (c: Pt4) =>
  `M ${c[0].x} ${c[0].y} C ${c[1].x} ${c[1].y} ${c[2].x} ${c[2].y} ${c[3].x} ${c[3].y}`;

/** Mixes a hex color with white to produce a lightened pastel tint. */
function pastelTint(hex: string, mixWithWhite: number): string {
  const r = parseInt(hex.slice(1, 3), 16) || 0;
  const g = parseInt(hex.slice(3, 5), 16) || 0;
  const b = parseInt(hex.slice(5, 7), 16) || 0;
  const t = Math.max(0, Math.min(1, mixWithWhite));
  const pr = Math.round(r + (255 - r) * t);
  const pg = Math.round(g + (255 - g) * t);
  const pb = Math.round(b + (255 - b) * t);
  return `#${pr.toString(16).padStart(2, "0")}${pg.toString(16).padStart(2, "0")}${pb.toString(16).padStart(2, "0")}`;
}

/** Mixes a hex colour toward the grey of the same lightness — the colour drained out of
 *  it, rather than the colour dimmed or lightened, both of which a landmass is doing
 *  already for other reasons. */
function greyed(hex: string, amount: number): string {
  const r = parseInt(hex.slice(1, 3), 16) || 0;
  const g = parseInt(hex.slice(3, 5), 16) || 0;
  const b = parseInt(hex.slice(5, 7), 16) || 0;
  const t = Math.max(0, Math.min(1, amount));
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  const mix = (c: number) => Math.round(c + (l - c) * t);
  return `#${mix(r).toString(16).padStart(2, "0")}${mix(g).toString(16).padStart(2, "0")}${mix(b).toString(16).padStart(2, "0")}`;
}

/** How much of its colour ungrouped ground has given up by the time the nodes are fully
 *  in. Nearly all of it: what is left is a warmth in the grey rather than a hue, which is
 *  enough to keep the landmass from reading as a different material and not enough to
 *  compete with a region. */
const GROUND_GREY = 0.86;

/**
 * Returns the pastel fill color for a graph blob.
 * Keeps graph blobs at 100% opacity always, washing out subtly as the camera zooms in —
 * through BOTH reveal thresholds when the graph has groups. (Regions themselves no longer
 * wash out — see groupFillColor — but the landmass still stands back for them.)
 *
 * And it gives up its COLOUR as well as its depth, on a graph that has regions. From the
 * air the tint is the graph's own identity — which shelf it came off — and it is the only
 * thing on screen wearing it. Close in it is competing: every region is a wash of its own
 * hue, and a landmass in a sixth hue underneath them reads as one more region rather than
 * as the ground they are drawn on. Draining it leaves the regions as the only coloured
 * things at the altitude where colour means "which region", so the ground a node stands on
 * says whether that node is in one. A graph with no regions keeps its tint all the way
 * down: there is nothing for it to be confused with, and the identity is worth more.
 */
function graphFillColor(tint: string, selected: boolean, groupAlpha: number, nodeAlpha: number, hasGroups: boolean): string {
  const baseWhite = selected ? 0.60 : 0.74;
  const wash = hasGroups ? 0.06 * groupAlpha + 0.10 * nodeAlpha : 0.16 * nodeAlpha;
  // Tied to the REGION reveal alone, and done by the end of it — unlike the wash above,
  // which goes on lightening all the way into the nodes. The ground is standing back for
  // one thing and one thing only, and that thing is on screen the moment groupAlpha is:
  // carrying the drain on into nodeAlpha as well meant the two colours that have to be
  // told apart were most alike at exactly the altitude the regions were arriving at, which
  // is the altitude the reader is deciding what is a region and what is bare ground.
  const grey = hasGroups ? GROUND_GREY * groupAlpha : 0;
  return pastelTint(greyed(tint, grey), Math.min(0.92, baseWhite + wash));
}

/**
 * Returns the pastel fill color for a group blob: fully opaque, and the same colour at
 * every altitude. It used to lighten as the nodes arrived, which drained a region of the
 * one thing that says which region it is at exactly the zoom where you read what is in it.
 */
function groupFillColor(tint: string, selected: boolean, nesting = 0): string {
  return pastelTint(tint, groupWhite(selected, nesting));
}

function groupWhite(selected: boolean, nesting: number): number {
  const baseWhite = selected ? 0.56 : 0.70;
  return Math.min(0.92, baseWhite + nesting * 0.04);
}

/** A subregion wears its family's colour (see familyTints), so what tells it from its
 *  siblings is its hatching: lines at its own angle, a step darker than the fill it sits
 *  on. The step is taken from the fill rather than fixed, so a selected region's lines
 *  darken along with it. */
const HATCH_DARKEN = 0.16;
/** Line pitch and weight in SCREEN pixels. The map zooms over orders of magnitude, and
 *  hatching fixed in layout units is fat stripes up close and a grey smear from the air;
 *  held on screen it reads as the same texture at every altitude. */
const HATCH_PITCH = 7;
const HATCH_LINE = 1.25;

/** How much of its ink an edge of the open node keeps at the end it arrives at. It leaves
 *  the parent at full strength and fades towards the child, the way its taper narrows, so
 *  at the node what it uses fades in and what uses it runs out dark. Only those edges: at
 *  rest, a line that fades before it lands can't be followed to where it goes. */
const EDGE_FADE = 0.22;

function MapBlob({ frame, scale, view, hovered, hoveredNodeId, faded, selectedNodeId }: {
  frame: Frame;
  scale: number;
  /** Where the camera is looking, in world coordinates, snapped by the caller. Everything
   *  outside it is left out of the document — see MapView's `cullRect`. */
  view: Box | null;
  hovered: boolean;
  /** What the pointer is actually over inside this graph — a region or a node — or null
   *  when it is over the landmass but nothing in particular. */
  hoveredNodeId?: string | null;
  /** Something elsewhere on the map is what the panel is showing, so this graph is
   *  context rather than the answer. */
  faded: boolean;
  /** undefined when this graph isn't the selected one; null when the graph itself is
   *  what's selected; an id when a node or group inside it is. */
  selectedNodeId?: string | null;
}) {
  const { entry, x, y, size, detail, groupAlpha, nodeAlpha, fit, dcx, dcy, dimmed } = frame;
  const tint = LAND_TINT;
  const isNodeSelected = Boolean(detail && selectedNodeId && detail.nodes.some((n) => n.id === selectedNodeId));
  const isGroupSelected = Boolean(detail && selectedNodeId && detail.groups.some((g) => g.id === selectedNodeId));
  const isGraphSelected = selectedNodeId === null;
  const selectedNode = isNodeSelected ? detail?.nodes.find((n) => n.id === selectedNodeId) : null;
  // Every region the open node sits inside, not just the innermost one: with nested
  // regions drawn, a node is in its subregion AND in everything containing it, and
  // dimming its outer regions away would hide where it is.
  const nodeRegions = selectedNode && detail?.graph
    ? new Set(detail.graph.nodes[selectedNode.id]?.groupPath ?? [])
    : null;
  const nodeInRegion = (gid: string) => nodeRegions?.has(gid) ?? false;
  /** True when `id` is a member of `gid`, however deep. */
  const memberOfRegion = (id: string, gid: string) =>
    (detail?.graph.nodes[id]?.groupPath ?? []).includes(gid);

  // What comes in and goes out of the node whose card is open, darkened out of the wash.
  // The map gave up its casings along with the graph view, so a crossing no longer says
  // which line passes over which; picking out one node's own edges answers that question
  // for the node the reader is actually asking about.
  const selectedEdges = useMemo(() => {
    if (!detail || selectedNodeId == null) return null;
    const set = new Set<number>();
    detail.edgeEnds.forEach((e, i) => {
      if (e.from === selectedNodeId || e.to === selectedNodeId) set.add(i);
    });
    return set.size > 0 ? set : null;
  }, [detail, selectedNodeId]);
  // The outline traced from real positions supersedes the cached silhouette as soon as
  // detail arrives. Both derive from the same node set (mapData.ts's shapeOf), so this
  // is the same shape drawn from better data, not a different one.
  const outline = detail?.outline || entry.path;
  const clip = localView(view, frame);
  const graphFill = graphFillColor(tint, isGraphSelected, groupAlpha, nodeAlpha, Boolean(detail && detail.groups.length > 0));
  // Pointing at a graph draws its rim and lifts it off the terrain (see graphHovered),
  // and that is the whole of what a hover does. Brightening the fill as well said the
  // same thing twice, in the one currency — how much colour a thing has — that the map
  // now spends on saying which thing the panel is showing.
  const graphHovered = hovered && !hoveredNodeId;
  // 2px, not the 3 it took when every blob was rimmed: a rim only has to beat what is
  // around it, and nothing around it is outlined any more.
  const outlineWidth = 2 / scale;
  // Pattern ids have to be unique across every graph on the map, and useId's colons are
  // not something to put inside url(#…).
  const patternPrefix = `hatch${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;

  return (
    <g
      className={`map-blob${dimmed ? " map-blob--dimmed" : faded ? " map-blob--faded" : ""}${selectedNodeId !== undefined ? " map-blob--selected" : ""}${detail ? " map-blob--detailed" : ""}`}
      aria-label={entry.title}
      aria-hidden={dimmed}
    >
      <title>{`${entry.title} — ${LIBRARY_LABEL}`}</title>
      <g transform={`translate(${x}, ${y})`}>
        {outline ? (
          <path
            className={`map-blob-outline${isGraphSelected ? " ambient amb-elevation-2 elevation-2 map-blob-outline--selected" : graphHovered ? " ambient amb-elevation-1 elevation-1 map-blob-outline--hovered" : ""}`}
            d={outline}
            transform={detail ? `scale(${fit}) translate(${-dcx}, ${-dcy})` : `scale(${size})`}
            style={{
              fill: graphFill,
              fillOpacity: 1,
              stroke: graphHovered ? HOVER_STROKE : "none",
              strokeWidth: graphHovered ? outlineWidth / (detail ? fit : size) : 0,
            }}
          />
        ) : (
          <circle
            className={`map-blob-core${isGraphSelected ? " ambient amb-elevation-2 elevation-2 map-blob-core--selected" : graphHovered ? " ambient amb-elevation-1 elevation-1 map-blob-core--hovered" : ""}`}
            r={size / 2}
            style={{
              fill: graphFill,
              fillOpacity: 1,
              stroke: graphHovered ? HOVER_STROKE : "none",
              strokeWidth: graphHovered ? outlineWidth : 0,
            }}
          />
        )}
      </g>

      {detail && groupAlpha > 0.001 && (
        <g transform={`translate(${x}, ${y}) scale(${fit}) translate(${-dcx}, ${-dcy})`}>
          {/* Each region carries its own colour, from the same tint cycle the graph view
              assigns, so a group reads as the same group in both places. */}
          {/* No outline. A region is a wash, not a shape with a rim — the same call
              GraphView.css makes for its own group blobs ("no hard border — blobs are
              annotation, not architecture; nesting reads through the translucent fills
              stacking"), which the map had not been following. A tinted 2px rim around
              every group drew a harder edge than anything inside it, and where regions
              overlap it drew two.

              The exception is the selected region, whose rim is the accent set in
              MapView.css. That one is not decoration: it is the only mark saying which
              region the panel is open on, and it has to survive the fill fading. */}
          {detail.groups.map((g, i) => {
            if (clip && !overlaps(clip, g.bounds)) return null;
            // A region inside a region waits for the nodes. Its outline sits entirely
            // within its parent's, so on empty ground it reads as a second, unexplained
            // shape; once the members it holds are drawn, the same outline reads as what
            // it is. This is what the map used to refuse to draw at all.
            if (g.nesting > 0 && nodeAlpha <= 0.001) return null;
            const selected = selectedNodeId === g.id;
            const fill = groupFillColor(g.tint, selected, g.nesting);
            let opacity = 1;
            if (isNodeSelected) {
              const isParent = nodeInRegion(g.id);
              opacity = isParent ? 0.9 : 0.25;
            } else if (isGroupSelected && !selected) {
              opacity = 0.25;
            }
            // The rim and lift follow the pointer, not the panel — see the landmass
            // outline above for why. A selected region says so by being the one that
            // kept its colour while its neighbours stood down.
            const underPointer = hoveredNodeId === g.id;
            const blob = (
              <path
                key={g.id}
                data-group-id={g.id}
                className={`map-group-blob${selected ? " ambient amb-elevation-2 elevation-2 map-group-blob--selected" : underPointer ? " ambient amb-elevation-1 elevation-1 map-group-blob--hovered" : ""}`}
                d={g.path}
                style={{
                  fill,
                  fillOpacity: opacity,
                  stroke: underPointer ? HOVER_STROKE : "none",
                  strokeWidth: underPointer ? 2 / scale / fit : 0,
                }}
              />
            );
            if (g.hatch === null) return blob;
            // The pattern lives in this group's own layout space (userSpaceOnUse under the
            // fit transform), so its tile is sized back out of the camera to stay
            // HATCH_PITCH on screen. A bar rather than a line on the tile's edge, which the
            // tile would clip to half its width.
            const px = 1 / (scale * fit);
            const id = `${patternPrefix}-${i}`;
            return (
              <g key={g.id}>
                <defs>
                  <pattern id={id} patternUnits="userSpaceOnUse" width={HATCH_PITCH * px} height={HATCH_PITCH * px} patternTransform={`rotate(${g.hatch})`}>
                    <rect width={HATCH_LINE * px} height={HATCH_PITCH * px}
                          fill={pastelTint(g.tint, groupWhite(selected, g.nesting) - HATCH_DARKEN)} />
                  </pattern>
                </defs>
                {blob}
                <path className="map-group-hatch" d={g.path} style={{ fill: `url(#${id})`, fillOpacity: opacity }} />
              </g>
            );
          })}
          {/* Sea lanes: the routes between regions, drawn over the water and under
              everything that arrives later. They come in with the regions, when the
              names and these routes are the whole of what the map can say, and they
              soften as the nodes arrive but never leave — the way the region fill drops
              to a wash rather than going out.

              The dash gaps are transparent, so the water a lane is sailing in shows
              through them: a route inside a region is drawn over that region's wash and
              is visibly inside it, and one in open water has the map's own ground between
              its dashes. That answers "which container is this link in" for free, which
              leaves the dashes themselves free to carry the DESTINATION — each half in
              the colour of the coast at the OTHER end, so the mark says where it leads
              from either end you happen to be reading it from. */}
          {detail.groupLinks.map((l, i) => {
            // Every route arrives with the names, including the ones with a plain node at
            // one end. Those used to wait for the nodes themselves, on the grounds that a
            // route has to leave from somewhere and that end was empty ground until then —
            // but what the reader gets at region altitude is the shape of the graph, and a
            // link half the picture is missing is worse than a link that lands somewhere
            // the terrain hasn't filled in yet. Its far end shows up underneath it.
            //
            // A route between two regions still can't be drawn before they are: an inner
            // region waits for the nodes, so the route joining two of them waits too.
            if (l.nesting > 0 && nodeAlpha <= 0.001) return null;
            if (clip && !overlaps(clip, l.bounds)) return null;
            // Whatever the panel has open answers first. A route touching it is one of
            // that thing's own connections — true of a node as much as of a region,
            // since a node can name a whole region as its parent — and is picked out of
            // the terrain; everything else gets out of the way of the answer.
            const touchesSelection = l.from === selectedNodeId || l.to === selectedNodeId;
            const opacity = isNodeSelected || isGroupSelected
              ? (touchesSelection ? 0.9 : 0.05)
              // Constant, like the regions themselves: a road is drawn in region colours
              // ON a region, and the two fading at different rates (or one not at all)
              // leaves the map saying the same thing at two volumes.
              : 0.62;
            // Thin in layout units so it grows with the camera like the ribbons do, with
            // a screen-space floor so a route is still a line — not a hairline that
            // disappears — at the altitude where the regions first arrive and the whole
            // graph is only a few hundred pixels across.
            const w = Math.max(detail.nodeRadius * 0.16, 1.3 / scale / fit);
            // Split the cubic at its midpoint (de Casteljau) so each half can carry a
            // colour. Each half is a cubic in its own right: the two inner points of the
            // subdivision are its control points.
            const p01 = { x: (l.a.x + l.c1.x) / 2, y: (l.a.y + l.c1.y) / 2 };
            const p12 = { x: (l.c1.x + l.c2.x) / 2, y: (l.c1.y + l.c2.y) / 2 };
            const p23 = { x: (l.c2.x + l.b.x) / 2, y: (l.c2.y + l.b.y) / 2 };
            const q0 = { x: (p01.x + p12.x) / 2, y: (p01.y + p12.y) / 2 };
            const q1 = { x: (p12.x + p23.x) / 2, y: (p12.y + p23.y) / 2 };
            const mid = { x: (q0.x + q1.x) / 2, y: (q0.y + q1.y) / 2 };
            // Each end is painted in the colour of the OTHER end — a route's colour says
            // where it LEADS, so the half you are looking at, and the port it sails out
            // of, are already the colour of the coast you would arrive at. Reading it the
            // other way round (each half in its own end's colour) told you where you
            // already were, which the region under the mark was saying anyway.
            const leavingTint = l.toTint;
            const arrivingTint = l.fromTint;
            const key = `${i}:${l.from}->${l.to}`;

            if (l.causeway) {
              // A ROAD: the two ends stand on the same ground, so there is nothing to sail
              // and the mark is the overland route between them — the length of a frontier
              // crossing where they share a border, the length of the country where they
              // don't. Solid with a tick at each end, where a lane is dashed: a different
              // mark for a different fact, so a road never reads as a sea route that has
              // run aground. Ticks run across the span, not along it, and both ends stand
              // in the region they belong to (graphRoads' reachInto clamps them to it).
              //
              // TAPERED, and that is what says which way it runs: widest where it leaves
              // the parent, ROAD_END of that where it reaches the child. Filled rather
              // than stroked, because a stroke has one width for its whole length — the
              // same reason the map's own edges are ribbons (see map-edge). The two
              // straight centrelines are still here underneath, unpainted: a closed
              // outline cannot answer where the road's two ENDS are or how long it is, and
              // those are the facts worth asserting about a mark whose whole job is to
              // land in two named regions.
              //
              // The two halves meet at the FRONTIER (see DetailGroupLink.seam), not at the
              // middle of the mark. A road changes colour because it has crossed from one
              // region's ground onto the other's, so the place it changes is a claim about
              // where that happens — and the middle is only that place when the mark
              // happens to be symmetric about it, which the ground rarely lets it be.
              const dx = l.b.x - l.a.x;
              const dy = l.b.y - l.a.y;
              const len = Math.hypot(dx, dy) || 1;
              const nx = -dy / len;
              const ny = dx / len;
              // Half-widths at the two ends, and at the join between the halves — the
              // taper is linear, so the join's is read off at however far along it sits.
              const hA = w * 1.3;
              const hB = hA * ROAD_END;
              const seamT = Math.hypot(l.seam.x - l.a.x, l.seam.y - l.a.y) / len;
              const hM = hA + (hB - hA) * seamT;
              const ribbon = (p: { x: number; y: number }, hp: number, q: { x: number; y: number }, hq: number) =>
                `M ${p.x + nx * hp} ${p.y + ny * hp} L ${q.x + nx * hq} ${q.y + ny * hq}`
                + ` L ${q.x - nx * hq} ${q.y - ny * hq} L ${p.x - nx * hp} ${p.y - ny * hp} Z`;
              // Each tick is cut to its own end's width, so the pair reinforces the taper
              // instead of arguing with it: two ticks of one length across a mark that
              // narrows read as a mistake in the narrowing. Thickness goes with length —
              // a tick kept at full weight while its length came down with the taper ends
              // up as long as it is thick, which is a dot on the end of the road rather
              // than a mark across it.
              const tick = (p: { x: number; y: number }, h: number) =>
                `M ${p.x - nx * h * 1.85} ${p.y - ny * h * 1.85} L ${p.x + nx * h * 1.85} ${p.y + ny * h * 1.85}`;
              const tickW = (h: number) => (h / hA) * w * 1.5;
              return (
                <g key={key} style={{ opacity }} data-link-from={l.from} data-link-to={l.to}>
                  <path
                    className="map-road"
                    d={ribbon(l.a, hA, l.seam, hM)}
                    style={{ fill: leavingTint ?? undefined }}
                  />
                  <path
                    className="map-road"
                    d={ribbon(l.seam, hM, l.b, hB)}
                    style={{ fill: arrivingTint ?? undefined }}
                  />
                  <path
                    className="map-group-link map-group-link--causeway"
                    d={`M ${l.a.x} ${l.a.y} L ${l.seam.x} ${l.seam.y}`}
                    style={{ strokeWidth: hA * 2 }}
                  />
                  <path
                    className="map-group-link map-group-link--causeway"
                    d={`M ${l.seam.x} ${l.seam.y} L ${l.b.x} ${l.b.y}`}
                    style={{ strokeWidth: hB * 2 }}
                  />
                  <path
                    className="map-group-link map-group-link--tick"
                    d={tick(l.a, hA)}
                    style={{ stroke: leavingTint ?? undefined, strokeWidth: tickW(hA) }}
                  />
                  <path
                    className="map-group-link map-group-link--tick"
                    d={tick(l.b, hB)}
                    style={{ stroke: arrivingTint ?? undefined, strokeWidth: tickW(hB) }}
                  />
                </g>
              );
            }

            // Below a couple of dashes' worth on screen, two colours in one line is a
            // shimmer rather than a signal — so a short lane draws neutral and lets the
            // ports carry the two ends instead. Measured along the control polygon rather
            // than port to port: a route that arcs round the outside of a join has its two
            // ends close together and plenty of line in between, and the straight-line
            // distance would call that long mark short.
            const px = (Math.hypot(l.c1.x - l.a.x, l.c1.y - l.a.y)
              + Math.hypot(l.c2.x - l.c1.x, l.c2.y - l.c1.y)
              + Math.hypot(l.b.x - l.c2.x, l.b.y - l.c2.y)) * fit * scale;
            const twoTone = px > 34;
            const dash = `${w * 2.4} ${w * 2}`;
            // What the PORT is built from, where `w` builds the lane. The two used to be
            // the same number, and a port sized off the line it sits on is a ring with
            // barely six pixels inside it — room for a dot and not for an arrow. A lane's
            // width is picked to keep a long line a line; a ring that has to hold a
            // readable mark needs whatever that mark needs, so it is measured against the
            // NODES, the one thing on this map drawn at the same size everywhere. Its
            // screen floor is the floor the port ring had before it, so a port is no more
            // prominent at region altitude than it has always been.
            const pw = Math.max(detail.nodeRadius * 0.26, 1.7 / scale / fit);
            // The port IS the direction mark: an arrowhead sitting on the coast, pointing
            // the way the route runs — out of the coast it leaves, into the coast it
            // arrives at. Both point downstream, toward the end the link goes TO; outward
            // from each end is the easy mistake and says the opposite, that the route runs
            // both ways.
            //
            // One mark rather than two. A ring with an arrow inside it needed the arrow to
            // be small enough to fit in the ring, and the ring is sized to sit on a line —
            // so the direction only became readable at an altitude the reader might never
            // fly to, and below it the mark said where a route met the coast but not which
            // way it was going. A mark that is only the arrowhead can be the whole size of
            // the port, which is the size the port was always allowed to be.
            //
            // And it is the lane's first and last DASH, not a mark laid over them: the head
            // has its own stretch of the run and the dashes start where it ends, so a lane
            // reads as a dashed line that begins and ends in an arrow. Drawn centred on the
            // port instead — which is what this did — the outgoing head had dashes coming
            // out from under it, which reads as a triangle dropped on the line rather than
            // as the line's own first mark. The arriving head looked right by luck: its
            // apex sits past the end of the run, where there are no dashes to show through.
            const headLen = pw * 2.4;
            const head = (tip: { x: number; y: number }, ax: number, ay: number) => {
              const bx = -ay;
              const by = ax;
              const back = (across: number) =>
                `${tip.x - ax * headLen + bx * pw * across} ${tip.y - ay * headLen + by * pw * across}`;
              return `M ${tip.x} ${tip.y} L ${back(1.05)} L ${back(-1.05)} Z`;
            };
            /** The unit tangent at one end of the run. */
            const unit = (dx: number, dy: number) => {
              const h = Math.hypot(dx, dy) || 1;
              return { x: dx / h, y: dy / h };
            };
            const ua = unit(l.c1.x - l.a.x, l.c1.y - l.a.y);
            const ub = unit(l.b.x - l.c2.x, l.b.y - l.c2.y);
            // De Casteljau again, this time to take the head's length off the end of a
            // half so the dashes don't run underneath it — plus one of the lane's own gaps
            // behind it. The gap is what makes the mark read as an arrow at all: run the
            // dashes right up to the outgoing head's point and the two merge into one
            // funnel, wide at the coast and tapering into the line, which is a shape that
            // says nothing about direction. Held off by a gap, the same triangle is the
            // first dash of the run, and the run begins in an arrow.
            //
            // The parameter is estimated off the chord, which understates the arc and so
            // trims a shade long — the safe way to be wrong, since the error shows as a
            // slightly wider gap behind the head rather than as a dash poking through it.
            const trim = (c: Pt4, atStart: boolean): Pt4 => {
              const chord = Math.hypot(c[3].x - c[0].x, c[3].y - c[0].y) || 1;
              const t = Math.min(0.45, (headLen + w * 2) / chord);
              const [x, y] = splitCubic(c, atStart ? t : 1 - t);
              return atStart ? y : x;
            };
            return (
              // The two ends are on the element as well as in the geometry: which coasts a
              // route actually joins is the thing worth asserting about it, and from the
              // outside a curve is otherwise just a curve.
              <g key={key} style={{ opacity }} data-link-from={l.from} data-link-to={l.to}>
                <path
                  className={`map-group-link${twoTone ? "" : " map-group-link--plain"}`}
                  d={cubicPath(trim([l.a, p01, q0, mid], true))}
                  style={{ stroke: twoTone ? (leavingTint ?? undefined) : undefined, strokeWidth: w, strokeDasharray: dash }}
                />
                <path
                  className={`map-group-link${twoTone ? "" : " map-group-link--plain"}`}
                  d={cubicPath(trim([mid, q1, p23, l.b], false))}
                  style={{ stroke: twoTone ? (arrivingTint ?? undefined) : undefined, strokeWidth: w, strokeDasharray: dash }}
                />
                {/* Ports: each end in the colour of the coast the route leads TO, which is
                    what keeps a short lane readable after the two-tone body has dropped
                    out — and what makes a port on a crowded coast say which of the routes
                    leaving it goes where.

                    Aimed by the TANGENT at each end, not by the chord between them: a lane
                    that bends right round an island leaves its port in a direction the
                    straight line between the two ports knows nothing about.

                    The outgoing head has its BASE on the coast and points away; the
                    arriving one has its APEX on the coast and points into it. Out and in —
                    and both pointing the same way, downstream, which is the whole claim. */}
                <path className="map-group-port"
                      d={head({ x: l.a.x + ua.x * headLen, y: l.a.y + ua.y * headLen }, ua.x, ua.y)}
                      style={{ fill: leavingTint ?? undefined }} />
                <path className="map-group-port" d={head(l.b, ub.x, ub.y)}
                      style={{ fill: arrivingTint ?? undefined }} />
              </g>
            );
          })}
          {nodeAlpha > nodeInteriorFrom() && (
            <g opacity={nodeAlpha}>
              {/* Edges live in the layout's PRE-rotation frame while node positions are
                  already rotated (layoutDAG.ts) — this wrapper is what lines the two up.
                  Nothing but the edge geometry may go inside it: a label in here would
                  come out on its side. */}
              {detail.rotateTransform && (
                <g transform={detail.rotateTransform}>
                  {/* Translucent tapered ribbons, filled rather than stroked, exactly as
                      the graph view draws them — the width lives in the geometry, in
                      layout units, so it scales with the camera instead of being divided
                      back out of it. That is what makes flying all the way in land on
                      something that looks like the graph rather than crossing over to it
                      at some arbitrary altitude. Paint order is free: one colour at one
                      alpha composites to the same result either way round. */}
                  {detail.edges.map((e, i) => {
                    // A member's own page lists everything that uses its class, so its lines
                    // are all there while it is open.
                    if (detail.edgeFolded[i] && detail.edgeEnds[i].from !== selectedNodeId) return null;
                    // edgeBounds is already in the node frame, which is the frame `clip`
                    // is in — the edge's own geometry stays on the other side of the
                    // rotation above, untouched. See detailLayout.ts.
                    if (clip && !overlaps(clip, detail.edgeBounds[i])) return null;
                    // A type, an import or a name in a comment is drawn fainter than a
                    // call, so what the change actually runs through stands out.
                    const weak = detail.edgeWeak[i] ? 0.45 : 1;
                    let edgeOpacity = 0.36 * weak;
                    if (isNodeSelected) {
                      edgeOpacity = selectedEdges?.has(i) ? (weak < 1 ? 0.65 : 1) : 0.05;
                    } else if (isGroupSelected) {
                      const edge = detail.edgeEnds[i];
                      const fromMember = edge && !!selectedNodeId && memberOfRegion(edge.from, selectedNodeId);
                      const toMember = edge && !!selectedNodeId && memberOfRegion(edge.to, selectedNodeId);
                      edgeOpacity = (fromMember && toMember) ? 0.45 : 0.05;
                    }
                    if (selectedEdges?.has(i)) {
                      const id = `${patternPrefix}-edge-${i}`;
                      return (
                        <g key={i}>
                          <linearGradient id={id} className="map-edge-fade" gradientUnits="userSpaceOnUse"
                                          x1={e.from.x} y1={e.from.y} x2={e.to.x} y2={e.to.y}>
                            <stop offset="0" />
                            <stop offset="1" stopOpacity={EDGE_FADE} />
                          </linearGradient>
                          <path className="map-edge map-edge--selected" d={e.ribbon}
                                style={{ fill: `url(#${id})`, fillOpacity: edgeOpacity }} />
                        </g>
                      );
                    }
                    return <path key={i} className="map-edge" d={e.ribbon} style={{ fillOpacity: edgeOpacity }} />;
                  })}
                </g>
              )}
              {/* The graph view's own node: a white disc with a dark rim and the node's
                  emoji in it. Drawn at the same radius and emoji size in layout units, so
                  flying all the way in lands on something that looks like the graph. */}
              {detail.nodes.map((n) => {
                if (clip && !inView(clip, n.x, n.y, detail.nodeRadius)) return null;
                const isSelected = selectedNodeId === n.id;
                const isHovered = hoveredNodeId === n.id;
                const isMember = isGroupSelected && !!selectedNodeId && memberOfRegion(n.id, selectedNodeId);
                const dimmedBySelection = (isNodeSelected && !isSelected) || (isGroupSelected && !isMember);
                const showHoverOutline = isHovered && !isSelected;
                const elevClass = isSelected
                  ? "ambient amb-elevation-2 elevation-2"
                  : showHoverOutline
                    ? "ambient amb-elevation-1 elevation-1"
                    : "ambient amb-elevation-0 elevation-0";
                return (
                  <g
                    key={n.id}
                    data-node-id={n.id}
                    className={`map-node ${elevClass}${isSelected ? " map-node--selected" : ""}${showHoverOutline ? " map-node--hovered" : ""}`}
                    style={{ opacity: dimmedBySelection && !isHovered ? 0.2 : 1 }}
                  >
                    <circle
                      className={`map-node-core ${elevClass}`}
                      cx={n.x}
                      cy={n.y}
                      r={detail.nodeRadius}
                      style={{
                        stroke: showHoverOutline ? HOVER_STROKE : "#dadce0",
                        strokeWidth: (showHoverOutline ? 2 : 1.5) / scale / fit,
                      }}
                    />
                    {n.emoji && (
                      <text
                        className="map-node-emoji"
                        x={n.x}
                        y={n.y}
                        dominantBaseline="central"
                        fontSize={detail.nodeRadius * 1.2}
                      >
                        {n.emoji}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          )}
        </g>
      )}
    </g>
  );
}

/** Compared field by field rather than by object identity: `frames` is rebuilt from
 *  scratch on every camera frame, so a fresh `frame` object arrives even when nothing
 *  about this graph has changed.
 *
 *  Which is most of the time, and the reason this exists. Everything below is either in
 *  WORLD coordinates (x, y, size — the parent <g> carries the camera) or a function of
 *  the camera's SCALE alone (the two alphas, and `scale` itself). Not one of them moves
 *  when the map is dragged. So for the whole of a pan — the longest and most common
 *  gesture there is, and the one where the reader is most likely to notice a dropped
 *  frame — React reconciles one transform attribute instead of every path, disc, glyph
 *  and ribbon on screen. */
export default memo(MapBlob, (a, b) => (
  a.scale === b.scale &&
  sameBox(a.view, b.view) &&
  a.hovered === b.hovered &&
  a.hoveredNodeId === b.hoveredNodeId &&
  a.faded === b.faded &&
  a.selectedNodeId === b.selectedNodeId &&
  a.frame.entry === b.frame.entry &&
  a.frame.detail === b.frame.detail &&
  a.frame.x === b.frame.x &&
  a.frame.y === b.frame.y &&
  a.frame.size === b.frame.size &&
  a.frame.fit === b.frame.fit &&
  a.frame.dcx === b.frame.dcx &&
  a.frame.dcy === b.frame.dcy &&
  a.frame.groupAlpha === b.frame.groupAlpha &&
  a.frame.nodeAlpha === b.frame.nodeAlpha &&
  a.frame.dimmed === b.frame.dimmed
));
