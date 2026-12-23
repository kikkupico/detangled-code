// Constant-size text for one graph: its groups' names, then its nodes'. All plain text
// with a light casing so it stays readable over the terrain; no chips, pills, or boxes.
//
// Text on a map holds its size as you zoom — it's chrome over the terrain, not part of
// it — so everything here is projected into screen space rather than counter-scaled
// inside the transformed group the geometry lives in.
//
// PAN-FREE screen space, though: every coordinate below is what the label's screen
// position would be with the camera's translate taken out, and MapView draws this inside
// a <g> carrying that translate. Nothing here changes when the map is merely dragged, so
// the memo at the bottom skips the whole component — placement included — for the whole
// of a pan. Multiply-by-scale is the only projection that happens here; the translate is
// one attribute on one parent element, written once per frame instead of once per label.
import { memo } from "react";
import {
  clamp, GROUP_LABEL_PX, inView, labelWidth, localView, NODE_LABEL_PX, nodeLabelWidth, overlaps, sameBox, trim,
  type Box, type Frame,
} from "./mapGeometry";
import { isLite, nodeInteriorFrom } from "./perf";

/** How many placements a group name tries before it settles or gives up. Sweeps
 *  the circle at 45° steps (8 candidates in total). The cheap tier evaluates every other
 *  step (4 candidates). */
function candidateCount(): number {
  return isLite() ? 4 : 8;
}

/** How many of a region's nodes are tried as somewhere to stand its name beside, when no
 *  spot around its centre is clear. */
const FALLBACK_DISCS = 12;

/** The ground a name covers, as boxes strung along it. One box round a diagonal name is
 *  mostly the empty corners either side of it, and would hide node names it never touches. */
function labelBoxes(l: GroupLabel): Box[] {
  const w = labelWidth(l.text, l.fontSize) / 2;
  const h = l.fontSize * 0.5;
  if (!l.rotate) return [{ x0: l.x - w, y0: l.y - h, x1: l.x + w, y1: l.y + h }];
  const rad = (l.rotate * Math.PI) / 180;
  const n = Math.max(1, Math.ceil(w / h));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n) * 2 * w - w;
    const cx = l.x + t * Math.cos(rad);
    const cy = l.y + t * Math.sin(rad);
    return { x0: cx - h, y0: cy - h, x1: cx + h, y1: cy + h };
  });
}

interface NodeLabel { id: string; text: string; x: number; y: number; box: Box }
interface GroupLabel { id: string; text: string; x: number; y: number; fontSize: number; rotate: number; nesting: number }

function MapLabels({ frame, scale, view, titleSeed, faded, selectedNodeId }: {
  frame: Frame;
  /** Something elsewhere on the map is what the panel is showing, so these names are
   *  context rather than the answer — the same standing-down their own terrain does. */
  faded?: boolean;
  /** The camera's scale alone. The translate is the caller's business — see the note above. */
  scale: number;
  /** Where the camera is looking, in world coordinates, snapped by the caller. A name for
   *  something off screen is a name nobody can read — and, more to the point, one nobody
   *  has to lay out. See MapView's `cullRect`. */
  view: Box | null;
  /** Where the graph's own name will print, in the same pan-free space, so group names
   *  don't collide with it. Rounded by the caller: it is a collision seed, and a name
   *  that shifts by three pixels must not cost a relayout of every region's label. */
  titleSeed: Box | null;
  selectedNodeId?: string | null;
}) {
  const { x, y, detail, groupAlpha, nodeAlpha, fit, dcx, dcy, dimmed } = frame;
  if (dimmed) return null;

  const isNodeSelected = Boolean(detail && selectedNodeId && detail.nodes.some((n) => n.id === selectedNodeId));
  const isGroupSelected = Boolean(detail && selectedNodeId && detail.groups.some((g) => g.id === selectedNodeId));

  // Detail label positions project through the same fit the geometry uses.
  const toScreenX = (px: number) => (x + (px - dcx) * fit) * scale;
  const toScreenY = (py: number) => (y + (py - dcy) * fit) * scale;
  const nodeRadiusPx = detail ? detail.nodeRadius * fit * scale : 0;
  const clip = localView(view, frame);

  // Node names have one place to go, under their node, so they are worked out first and
  // the region names find their way round them.
  const nodeLabels: NodeLabel[] = [];
  if (detail && nodeAlpha > nodeInteriorFrom() && nodeRadiusPx > 9) {
    for (const n of detail.nodes) {
      if (clip && !inView(clip, n.x, n.y, detail.nodeRadius)) continue;
      const text = trim(n.title, 22);
      const lx = toScreenX(n.x);
      const ly = toScreenY(n.y) + nodeRadiusPx + clamp(nodeRadiusPx * 0.6, 9, 15);
      const w = nodeLabelWidth(text, NODE_LABEL_PX) / 2;
      const h = NODE_LABEL_PX * 0.5;
      nodeLabels.push({ id: n.id, text, x: lx, y: ly, box: { x0: lx - w, y0: ly - h, x1: lx + w, y1: ly + h } });
    }
  }

  const groupLabels: GroupLabel[] = [];
  if (detail && groupAlpha > 0.001) {
    const taken: Box[] = [];

    // Seed taken with the graph's own title if visible, so group names don't collide with it
    if (titleSeed) taken.push(titleSeed);

    /** How far clear of the coast a region's name stands, as a fraction of its own type
     *  size. Zero — names graze the coast, and that is the look: standing them off it,
     *  even by half a cap height, reads as a name that has come loose from the thing it
     *  is naming rather than as one placed on it. What the gap was reached for is a name
     *  that doesn't sit on top of something else, and the passes below get that directly
     *  by asking what is there. */
    const GAP_RATIO = 0;
    /** Points either side of centre that a name is checked along, when it is being pushed
     *  clear of a coast. */
    const LABEL_SAMPLES = 4;
    /** How finely a route is chopped up before a name is asked to keep off it. */
    const LINK_SAMPLES = 10;

    // Every group's screen-space bounding box, and every node's, computed ONCE.
    //
    // They used to be projected inside the candidate loop, which meant every one of a
    // region's two dozen trial placements re-multiplied every node in the graph through
    // the camera before it could compare a single rectangle: G × 24 × N projections per
    // frame, where the answers are the same N rectangles every time. Hoisting them leaves
    // the same comparisons over the same boxes — identical placements out — with the
    // arithmetic done N + G times instead.
    const groupBoxes = new Map<string, Box>();
    for (const g of detail.groups) {
      if (clip && !overlaps(clip, g.bounds)) continue;
      groupBoxes.set(g.id, {
        x0: toScreenX(g.bounds.x0), y0: toScreenY(g.bounds.y0),
        x1: toScreenX(g.bounds.x1), y1: toScreenY(g.bounds.y1),
      });
    }
    // Every route between regions, as a run of small screen-space boxes along its curve.
    // A name laid over a lane hides the one mark saying these two regions are joined at
    // all, and the lane cannot move out of the way — where it runs is the whole of what it
    // says, while a name has seven other places it could go. Boxed per sample rather than
    // by the curve's hull, which for anything but a short straight run is mostly the empty
    // ground either side of it.
    const linkBoxes: Box[] = [];
    for (const l of detail.groupLinks) {
      if (l.nesting > 0 && nodeAlpha <= 0.001) continue;
      if (clip && !overlaps(clip, l.bounds)) continue;
      const pad = 3;
      let prev: { x: number; y: number } | null = null;
      for (let i = 0; i <= LINK_SAMPLES; i++) {
        const t = i / LINK_SAMPLES;
        const mt = 1 - t;
        const px = mt * mt * mt * l.a.x + 3 * mt * mt * t * l.c1.x + 3 * mt * t * t * l.c2.x + t * t * t * l.b.x;
        const py = mt * mt * mt * l.a.y + 3 * mt * mt * t * l.c1.y + 3 * mt * t * t * l.c2.y + t * t * t * l.b.y;
        const q = { x: toScreenX(px), y: toScreenY(py) };
        if (prev) {
          linkBoxes.push({
            x0: Math.min(prev.x, q.x) - pad, y0: Math.min(prev.y, q.y) - pad,
            x1: Math.max(prev.x, q.x) + pad, y1: Math.max(prev.y, q.y) + pad,
          });
        }
        prev = q;
      }
    }

    // Nodes are only consulted by the pass that keeps a name off a node it doesn't
    // belong to, so on the cheap tier — where that pass doesn't run — they aren't built.
    const lite = isLite();
    const nodeBoxes: { groupId: string | undefined; box: Box }[] = [];
    if (!lite) {
      const pad = nodeRadiusPx + 4;
      for (const n of detail.nodes) {
        if (clip && !inView(clip, n.x, n.y, detail.nodeRadius)) continue;
        const nx = toScreenX(n.x);
        const ny = toScreenY(n.y);
        nodeBoxes.push({
          groupId: detail.graph.nodes[n.id]?.group,
          box: { x0: nx - pad, y0: ny - pad, x1: nx + pad, y1: ny + pad },
        });
      }
    }

    // detail.groups arrives biggest-first (detailLayout.ts), so the largest region
    // claims its label placement first.
    for (const g of detail.groups) {
      if (!groupBoxes.has(g.id)) continue;   // off screen — see the cull above
      // A region inside a region has no name on screen until the region itself is
      // drawn, which is when its members arrive (MapBlob) — a name over ground that
      // shows no outline names nothing.
      if (g.nesting > 0 && nodeAlpha <= 0.001) continue;
      const text = trim(g.title, 28).toUpperCase();
      // Each level in stands a step smaller, so the hierarchy reads off the type the way
      // it does on any map: countries above regions above districts.
      const fontSize = GROUP_LABEL_PX * Math.pow(0.84, Math.min(g.nesting, 3));
      const h = fontSize * 0.7;
      const w = labelWidth(text, fontSize) / 2;

      const gCx = toScreenX(g.cx);
      const gCy = toScreenY(g.cy);

      // When nodes are hidden (nodeAlpha === 0), group label is centered in the group blob.
      const centerBox: Box = { x0: gCx - w, y0: gCy - h, x1: gCx + w, y1: gCy + h };
      if (nodeAlpha <= 0.001) {
        if (!taken.some((t) => overlaps(t, centerBox))) {
          taken.push(centerBox);
          groupLabels.push({ id: g.id, text, x: gCx, y: gCy, fontSize, rotate: 0, nesting: g.nesting });
        }
        continue;
      }

      // How far the COAST is, in each of the directions a name may be placed — measured on
      // the silhouette itself when the detail was built (see DetailGroup.reach), and merely
      // scaled into screen space here.
      //
      // This used to be an ellipse fitted to the bounding box, with its aspect capped,
      // and it was wrong in both directions at once. Uncapped, a long thin region's ellipse
      // reached toward a corner of a box its outline never comes near and the name floated
      // off into open ground; capped, a wide shallow region got an ellipse narrower than
      // itself and the name landed INSIDE the blob it was naming. Both of those are on
      // screen in the same graph, which is the tell that no ellipse was going to do it.
      const gb = groupBoxes.get(g.id)!;
      const unit = fit * scale;
      /** Screen distance from the region's centre to its coast, along `angle`. Falls back
       *  to the old box ellipse in a direction the coast is not in at all — a bent region
       *  whose centre is out at sea has rays that never meet it. */
      const steps = g.reach.length;
      const stepAngle = (2 * Math.PI) / steps;
      const coastAt = (angle: number, cos: number, sin: number) => {
        const i = ((Math.round(angle / stepAngle) % steps) + steps) % steps;
        const r = (g.reach[i] ?? 0) * unit;
        if (r > 0) return r;
        const rx = (gb.x1 - gb.x0) / 2;
        const ry = (gb.y1 - gb.y0) / 2;
        return Math.hypot(rx * cos, ry * sin);
      };
      /** How far out along `angle` the name's near edge has to sit for the WHOLE of it to
       *  clear the coast — not just the point of it that lies on that angle.
       *
       *  A name is a long straight bar and the placement is radial, so pushing its centre
       *  clear in one direction leaves both of its ends swinging back over whatever the
       *  outline does to either side — and an outline made of overlapping discs does
       *  something to either side of almost every direction. The result is a name lying
       *  across a lobe with a clean gap in the middle of it, which reads as no gap at all.
       *
       *  Asking for the largest coast reach over the angular span the name covers is the
       *  obvious fix and is wrong: it treats the name as an ARC at one radius, so a lobe
       *  off to one side pushes the whole name out by the lobe's full depth. A point `t`
       *  along the bar from its centre is `hypot(d, t)` from the region, not `d` — further
       *  out the further along it you look — so what has to hold is that hypotenuse
       *  against the reach at that point's OWN angle. Solved by walking the bar, taking
       *  the distance each point demands, and re-walking it at the new radius until it
       *  settles, which it does in a pass or two: moving out only ever narrows the span
       *  the bar covers. */
      // However far the solve below wants to go, a name never stands further out than the
      // region's own footprint reaches. `w` is constant on screen while the coast grows
      // with the camera, so at the altitude where a region is a few dozen pixels across
      // the name subtends most of a circle around it and the solve — correctly, on its own
      // terms — answers that nothing short of flying off will clear it. The reader sees a
      // name shoot away from its region and come back as they zoom. Better a name that
      // overlaps a small blob than one that has left it.
      const footprint = Math.hypot((gb.x1 - gb.x0) / 2, (gb.y1 - gb.y0) / 2);
      const coastFor = (angle: number, cos: number, sin: number) => {
        let d = coastAt(angle, cos, sin);
        if (!(d > 0)) return d;
        const cap = Math.max(d, footprint);
        for (let pass = 0; pass < 4; pass++) {
          let need = d;
          for (let j = -LABEL_SAMPLES; j <= LABEL_SAMPLES; j++) {
            const t = (j / LABEL_SAMPLES) * w;
            const a = angle + Math.atan2(t, d);
            const r = coastAt(a, Math.cos(a), Math.sin(a));
            // hypot(need, t) >= r, i.e. this point of the bar is at or past the coast.
            need = Math.max(need, Math.sqrt(Math.max(0, r * r - t * t)));
          }
          need = Math.min(need, cap);
          if (need <= d + 0.5) break;
          d = need;
        }
        return d;
      };

      // Direction from graph center toward this group's center — used to prioritize
      // Direction from graph center toward this group's center — used to prioritize
      // candidate angles that face outward into negative space along diagonal directions.
      const gDx = g.cx - dcx;
      const gDy = g.cy - dcy;
      const outwardAngle = Math.atan2(gDy, gDx);

      // Snap outward direction to the nearest diagonal direction (45°, 135°, 225°, 315°)
      const k = Math.round((outwardAngle - Math.PI / 4) / (Math.PI / 2));
      const baseDiagonal = Math.PI / 4 + k * (Math.PI / 2);
      const NUM_CANDIDATES = candidateCount();
      const candidateAngles: number[] = [];
      for (let i = 0; i < NUM_CANDIDATES; i++) {
        // Alternate positive and negative 90° offsets to stay along diagonal directions
        const step = Math.ceil(i / 2) * (Math.PI / 2);
        const sign = i % 2 === 0 ? 1 : -1;
        candidateAngles.push(baseDiagonal + (i === 0 ? 0 : sign * step));
      }

      // Try placing the label at each candidate angle, giving up one thing at a time.
      // Pass 1: avoids labels, other group blobs, the routes between regions, and
      //         non-member nodes.
      // Pass 2: allows proximity to non-member nodes — a name crossing a node it isn't
      //         about is a smaller loss than a name that has gone somewhere arbitrary.
      // Pass 3: allows a route too, rather than dropping the name entirely.
      // On the cheap tier the node pass is skipped: it is the one part of this that scales
      // with the size of the graph, and what it buys is a name that clears a node it isn't
      // about — worth a millisecond, not worth ten.
      let placed = false;
      const passes: [boolean, boolean][] = lite
        ? [[true, false], [true, true]]
        : [[false, false], [true, false], [true, true]];
      for (const [allowNonMemberOverlap, allowLinkOverlap] of passes) {
        for (const angle of candidateAngles) {
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);

          // Point on the coast itself
          const coast = coastFor(angle, cos, sin);
          const bx = gCx + coast * cos;
          const by = gCy + coast * sin;

          // Tangential rotation: the label reads left-to-right along the blob contour.
          // For angles pointing up-right or down-right the tangent already reads L→R.
          // For angles pointing left, flip 180° so text doesn't appear upside-down.
          let tangent = angle + Math.PI / 2;           // perpendicular to the radial
          // Normalise to (−π, π]
          tangent = tangent - Math.round(tangent / (2 * Math.PI)) * 2 * Math.PI;
          // Keep text right-side up: if it would be upside-down, flip it
          if (tangent > Math.PI / 2) tangent -= Math.PI;
          if (tangent < -Math.PI / 2) tangent += Math.PI;
          // Rotation must be one of the diagonal directions (45° or -45°)
          let rotateDeg = Math.round(((tangent * 180) / Math.PI) / 45) * 45;
          if (rotateDeg === 0 || Math.abs(rotateDeg) === 90) {
            rotateDeg = tangent >= 0 ? 45 : -45;
          }
          const snappedTangent = (rotateDeg * Math.PI) / 180;

          // Place label center slightly outside the boundary
          const offset = h + fontSize * GAP_RATIO;     // push center past the edge, and clear
          const lx = bx + offset * cos;
          const ly = by + offset * sin;

          // Axis-aligned bounding box of the rotated label (conservative estimate)
          const absC = Math.abs(Math.cos(snappedTangent));
          const absS = Math.abs(Math.sin(snappedTangent));
          const halfW = w * absC + h * absS;
          const halfH = w * absS + h * absC;
          const candBox: Box = {
            x0: lx - halfW, y0: ly - halfH,
            x1: lx + halfW, y1: ly + halfH,
          };

          // At zoom out (nodeAlpha <= 0.05), label stays horizontal (0°).
          // As it moves out on zoom, it takes one of the diagonal directions (±45°).
          // Intermediate rotation angles are avoided.
          const curRotate = nodeAlpha <= 0.05 ? 0 : rotateDeg;
          const curRotRad = (curRotate * Math.PI) / 180;
          const curAbsC = Math.abs(Math.cos(curRotRad));
          const curAbsS = Math.abs(Math.sin(curRotRad));
          const curHalfW = w * curAbsC + h * curAbsS;
          const curHalfH = w * curAbsS + h * curAbsC;

          // Animated position: slide from center to final position with nodeAlpha
          const curX = gCx + (lx - gCx) * nodeAlpha;
          const curY = gCy + (ly - gCy) * nodeAlpha;
          const curBox: Box = {
            x0: curX - curHalfW, y0: curY - curHalfH,
            x1: curX + curHalfW, y1: curY + curHalfH,
          };

          // Must not collide with already-placed labels (check both final & animated pos)
          if (taken.some((t) => overlaps(t, curBox) || overlaps(t, candBox))) continue;

          // Must not overlap any other group's blob
          let overlapsOtherGroup = false;
          for (const og of detail.groups) {
            if (og.id === g.id) continue;
            const ob = groupBoxes.get(og.id);
            if (ob && overlaps(candBox, ob)) { overlapsOtherGroup = true; break; }
          }
          if (overlapsOtherGroup) continue;

          if (!allowLinkOverlap && linkBoxes.some((lb) => overlaps(candBox, lb) || overlaps(curBox, lb))) continue;

          if (!allowNonMemberOverlap) {
            // Must not overlap non-member nodes
            let overlapsNonMember = false;
            for (const nb of nodeBoxes) {
              if (nb.groupId === g.id) continue;
              if (overlaps(candBox, nb.box)) { overlapsNonMember = true; break; }
            }
            overlapsNonMember ||= nodeLabels.some((l) => overlaps(candBox, l.box));
            if (overlapsNonMember) continue;
          }

          // Valid placement — record it
          taken.push(curBox);
          groupLabels.push({
            id: g.id, text,
            x: curX, y: curY,
            fontSize, rotate: curRotate,
            nesting: g.nesting,
          });
          placed = true;
          break;
        }
        if (placed) break;
      }
      if (placed) continue;

      // Every place outside was blocked, so the name goes on the region's own ground: at
      // its centre if that is clear, else a line or more above or below it, else over one
      // of its nodes. Clear means of every name and every node, its own included — a
      // region of one node has that node at its centre.
      const boxAt = (cx: number, cy: number): Box => ({ x0: cx - w, y0: cy - h, x1: cx + w, y1: cy + h });
      const spots = [{ x: gCx, y: gCy }];
      const line = fontSize * 1.3;
      for (let dy = line; dy < (gb.y1 - gb.y0) / 2; dy += line) {
        spots.push({ x: gCx, y: gCy - dy }, { x: gCx, y: gCy + dy });
      }
      for (const d of g.discs.slice(0, FALLBACK_DISCS)) {
        spots.push({ x: toScreenX(d.x), y: toScreenY(d.y) - nodeRadiusPx - h - 4 });
      }
      /** On this region's ground and not a neighbour's: over one of its discs, and nearer
       *  to it than to any disc the outline was cut against. */
      const onOwnGround = (p: { x: number; y: number }) => {
        const near = (ds: { x: number; y: number }[]) =>
          ds.reduce((m, d) => Math.min(m, Math.hypot(toScreenX(d.x) - p.x, toScreenY(d.y) - p.y)), Infinity);
        const own = near(g.discs);
        return own < g.discR * unit && own <= near(g.rivals);
      };
      const spot = spots.find((p) => {
        const box = boxAt(p.x, p.y);
        return !taken.some((t) => overlaps(t, box))
          && !nodeLabels.some((l) => overlaps(l.box, box))
          && !detail.nodes.some((n) => {
            const nx = toScreenX(n.x);
            const ny = toScreenY(n.y);
            return overlaps(box, { x0: nx - nodeRadiusPx, y0: ny - nodeRadiusPx, x1: nx + nodeRadiusPx, y1: ny + nodeRadiusPx });
          })
          && onOwnGround(p);
      })
        // Nowhere is clear. An inner region's name waits for the reader to come closer; an
        // outer one is the bigger landmark, so it keeps the centre and node names give way.
        ?? (g.nesting === 0 && !taken.some((t) => overlaps(t, centerBox)) ? spots[0] : null);
      if (spot) {
        taken.push(boxAt(spot.x, spot.y));
        groupLabels.push({ id: g.id, text, x: spot.x, y: spot.y, fontSize, rotate: 0, nesting: g.nesting });
      }
    }
  }

  // A node's name gives way to a region's or the graph's, except the one that is open.
  const claimed = groupLabels.flatMap(labelBoxes);
  if (titleSeed) claimed.push(titleSeed);
  const shownNodeLabels = nodeLabels.filter((l) => l.id === selectedNodeId || !claimed.some((b) => overlaps(b, l.box)));

  return (
    <g className={faded ? "map-labels--faded" : undefined}>
      {shownNodeLabels.map((n) => {
        const isSelected = selectedNodeId === n.id;
        const isMember = isGroupSelected && !!selectedNodeId
          && (detail?.graph.nodes[n.id]?.groupPath ?? []).includes(selectedNodeId);
        const dimmedNode = (isNodeSelected && !isSelected) || (isGroupSelected && !isMember);
        return (
          <text
            key={n.id}
            className="map-node-label"
            x={n.x}
            y={n.y}
            textAnchor="middle"
            fontSize={NODE_LABEL_PX}
            opacity={dimmedNode ? nodeAlpha * 0.15 : nodeAlpha}
          >
            {n.text}
          </text>
        );
      })}
      {/* Group names sit outside the group blobs in negative space around the graph,
          close enough to read with their region while leaving the graph's internal nodes
          and edges uncluttered. */}
      {groupLabels.map((g) => {
        const selected = selectedNodeId === g.id;
        const dimmedLabel = isNodeSelected || (isGroupSelected && !selected);
        // An inner name arrives with the members that explain it, so it fades in on the
        // same curve their own discs do rather than snapping on at the group tier.
        const tierAlpha = g.nesting > 0 ? groupAlpha * nodeAlpha : groupAlpha;
        return (
          <text
            key={g.id}
            className="map-group-label"
            x={g.x}
            y={g.y}
            textAnchor="middle"
            fontSize={g.fontSize}
            opacity={dimmedLabel ? tierAlpha * 0.15 : tierAlpha}
            transform={g.rotate ? `rotate(${g.rotate}, ${g.x}, ${g.y})` : undefined}
          >
            {g.text}
          </text>
        );
      })}
    </g>
  );
}

/** Compared field by field rather than by object identity, because `frames` is rebuilt
 *  from scratch on every camera frame — a fresh object per graph, holding the same
 *  numbers. The fields listed are the whole of what the render above reads; note what is
 *  absent, which is the point of the exercise: the camera's translate. A drag changes
 *  nothing here, so this returns true for every frame of one and the placement pass — the
 *  most expensive thing on the map's critical path — doesn't run. */
export default memo(MapLabels, (a, b) => (
  a.scale === b.scale &&
  sameBox(a.view, b.view) &&
  a.selectedNodeId === b.selectedNodeId &&
  sameBox(a.titleSeed, b.titleSeed) &&
  a.frame.entry === b.frame.entry &&
  a.frame.detail === b.frame.detail &&
  a.frame.x === b.frame.x &&
  a.frame.y === b.frame.y &&
  a.frame.fit === b.frame.fit &&
  a.frame.dcx === b.frame.dcx &&
  a.frame.dcy === b.frame.dcy &&
  a.faded === b.faded &&
  a.frame.groupAlpha === b.frame.groupAlpha &&
  a.frame.nodeAlpha === b.frame.nodeAlpha &&
  a.frame.dimmed === b.frame.dimmed
));
