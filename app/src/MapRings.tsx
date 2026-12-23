// The rings of code a change reaches, drawn around its graph (see ringLayout.ts).
import { memo } from "react";
import { LAND_TINT, labelWidth, overlaps, trim, type Box, type Frame } from "./mapGeometry";
import { reachedFrom, ringLayoutOf, ringLinks, type RingCluster } from "./ringLayout";

/** How strongly each ring's groups are drawn: the further out, the weaker the claim. */
const FADE = [0.85, 0.55, 0.32];

interface Props {
  frame: Frame;
  scale: number;
  /** The node or region the panel is open on. */
  selectedNodeId?: string | null;
  /** The group of places whose card is open. */
  picked: string | null;
}

const litCount = (c: RingCluster, reached: Set<string> | null) => (reached ? c.places.filter((p) => reached.has(p.id)).length : c.places.length);

/** The ground and the groups, under the graph and in its own space. */
export const MapRings = memo(function MapRings({ frame, scale, selectedNodeId, picked }: Props) {
  const { detail, x, y, fit, dcx, dcy } = frame;
  const rings = detail && ringLayoutOf(detail);
  if (!detail || !rings) return null;
  const reached = reachedFrom(detail, selectedNodeId);
  const px = 1 / (scale * fit);
  return (
    <g className="map-rings" transform={`translate(${x}, ${y}) scale(${fit}) translate(${-dcx}, ${-dcy})`}>
      {[...rings.bands].reverse().map((d, i) => <path key={i} className="map-ring-band" d={d} fill={LAND_TINT} fillOpacity={0.055} />)}
      {reached && selectedNodeId && ringLinks(detail, rings, reached, selectedNodeId).map((l, i) => (
        <line key={i} className="map-ring-link" x1={l.from.x} y1={l.from.y} x2={l.to.x} y2={l.to.y}
              stroke={LAND_TINT} strokeOpacity={FADE[l.ring - 1]} strokeWidth={1.75 * px} />
      ))}
      {rings.clusters.map((c) => {
        const lit = litCount(c, reached) > 0;
        return (
          <circle key={c.id} data-ring={c.ring} className={`map-ring-dot${lit ? "" : " map-ring-dot--off"}`} cx={c.x} cy={c.y} r={c.r}
                  fill={LAND_TINT} fillOpacity={FADE[c.ring - 1] * (lit ? 1 : 0.25)}
                  stroke={picked === c.id ? "var(--text-primary)" : "none"} strokeWidth={2 * px} />
        );
      })}
    </g>
  );
});

const FONT = 11;

/** Their names, at one size on screen. A name that would print over one nearer the graph is
 *  left out, and comes back closer in. */
export const MapRingLabels = memo(function MapRingLabels({ frame, scale, selectedNodeId }: Omit<Props, "picked">) {
  const { detail, x, y, fit, dcx, dcy } = frame;
  const rings = detail && ringLayoutOf(detail);
  if (!detail || !rings) return null;
  const reached = reachedFrom(detail, selectedNodeId);
  const taken: Box[] = rings.clusters.map((c) => {
    const [cx, cy, r] = [(x + (c.x - dcx) * fit) * scale, (y + (c.y - dcy) * fit) * scale, c.r * fit * scale * 0.8];
    return { x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r };
  });
  return (
    <g className="map-ring-labels">
      {rings.clusters.map((c, i) => {
        const n = litCount(c, reached);
        if (!n) return null;
        const text = `${trim(c.label, 30)} ${n}`;
        const w = labelWidth(text, FONT) * 0.8;
        const r = c.r * fit * scale + 5;
        // Beside the group on its outer side, or above or below it where the ring runs level.
        const side = Math.abs(c.out.x) > 0.5 ? Math.sign(c.out.x) : 0;
        const lx = (x + (c.x - dcx) * fit) * scale + side * r;
        const ly = (y + (c.y - dcy) * fit) * scale + (side ? 0 : Math.sign(c.out.y || 1) * (r + FONT / 2));
        const x0 = side > 0 ? lx : side < 0 ? lx - w : lx - w / 2;
        const box = { x0, y0: ly - FONT * 0.7, x1: x0 + w, y1: ly + FONT * 0.7 };
        if (taken.some((b, k) => k !== i && overlaps(b, box))) return null;
        taken.push(box);
        return (
          <text key={c.id} className="map-ring-label" x={lx} y={ly} fontSize={FONT} opacity={c.ring === 3 ? 0.7 : 1}
                textAnchor={side > 0 ? "start" : side < 0 ? "end" : "middle"}>{text}</text>
        );
      })}
    </g>
  );
});
