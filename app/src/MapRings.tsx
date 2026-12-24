// The rings of code a change reaches, drawn around its graph (see ringLayout.ts).
import { memo } from "react";
import { LAND_TINT, nodeLabelWidth, trim, type Frame } from "./mapGeometry";
import { reachedFrom, ringLayoutOf, ringLinks, type RingSlice } from "./ringLayout";

/** How strongly each ring is drawn: the further out, the weaker the claim. */
const FADE = [0.42, 0.27, 0.15];
const LINK_FADE = [0.85, 0.6, 0.4];

interface Props {
  frame: Frame;
  scale: number;
  /** The node or region the panel is open on. */
  selectedNodeId?: string | null;
  /** The slice whose card is open. */
  picked: string | null;
}

const litCount = (s: RingSlice, reached: Set<string> | null) => (reached ? s.places.filter((p) => reached.has(p.id)).length : s.places.length);

/** The rings themselves, under the graph and in its own space. */
export const MapRings = memo(function MapRings({ frame, scale, selectedNodeId, picked }: Props) {
  const { detail, x, y, fit, dcx, dcy } = frame;
  const rings = detail && ringLayoutOf(detail);
  if (!detail || !rings) return null;
  const reached = reachedFrom(detail, selectedNodeId);
  const px = 1 / (scale * fit);
  // The picked one last, so that its neighbours don't cover its edge.
  const slices = [...rings.slices].sort((a, b) => Number(a.id === picked) - Number(b.id === picked));
  return (
    <g className="map-rings" transform={`translate(${x}, ${y}) scale(${fit}) translate(${-dcx}, ${-dcy})`}>
      <path d={rings.ground} fill={LAND_TINT} fillOpacity={0.08} />
      {slices.map((s) => {
        const lit = litCount(s, reached) > 0;
        return (
          <path key={s.id} data-ring={s.ring} d={s.d} fillRule="evenodd"
                className={`map-ring-slice${lit ? "" : " map-ring-slice--off"}${lit && picked === s.id ? " map-ring-slice--picked" : ""}`}
                fill={LAND_TINT} fillOpacity={FADE[s.ring - 1] * (lit ? 1 : 0.2)} strokeWidth={2 * px} />
        );
      })}
      {reached && selectedNodeId && ringLinks(detail, rings, reached, selectedNodeId).map((l, i) => (
        <line key={i} className="map-ring-link" x1={l.from.x} y1={l.from.y} x2={l.to.x} y2={l.to.y}
              stroke={LAND_TINT} strokeOpacity={LINK_FADE[l.ring - 1]} strokeWidth={1.75 * px} />
      ))}
    </g>
  );
});

const FONT = 11;
/** Fewer letters of a folder than this say nothing. */
const MIN_LETTERS = 6;
const ownName = (label: string) => label.replace(/^[^/]+\/(?=.)/, "");

/** Their names, at one size on screen, each written along its slice and cut to fit it. One
 *  with no room for a name is left without, and gets it closer in. */
export const MapRingLabels = memo(function MapRingLabels({ frame, scale, selectedNodeId }: Omit<Props, "picked">) {
  const { detail, x, y, fit, dcx, dcy } = frame;
  const rings = detail && ringLayoutOf(detail);
  if (!detail || !rings) return null;
  const reached = reachedFrom(detail, selectedNodeId);
  return (
    <g className="map-ring-labels">
      {rings.slices.map((s, i) => {
        const n = litCount(s, reached);
        if (!n) return null;
        const line = s.spine.map((p) => ({ x: (x + (p.x - dcx) * fit) * scale, y: (y + (p.y - dcy) * fit) * scale }));
        const lengths = line.map(() => 0);
        for (let k = 1; k < line.length; k++) lengths[k] = lengths[k - 1] + Math.hypot(line[k].x - line[k - 1].x, line[k].y - line[k - 1].y);
        const length = lengths[line.length - 1];
        const letters = Math.min(30, Math.floor((length - 12) / nodeLabelWidth("x", FONT)) - ` ${n}`.length);
        // Without its parent sooner than cut short, unless that is all that tells it from
        // another: every package's code may be in a folder called src.
        const own = ownName(s.label);
        const alone = !rings.slices.some((o) => o !== s && o.ring === s.ring && ownName(o.label) === own);
        const name = s.label.length > letters && alone ? own : s.label;
        if (letters < Math.min(MIN_LETTERS, name.length)) return null;
        const text = `${trim(name, letters)} ${n}`;
        // Left to right where the label is, whichever way round the ring runs there.
        const half = Math.min(length, nodeLabelWidth(text, FONT)) / 2;
        const after = (at: number) => line[Math.max(0, lengths.findIndex((l) => l >= at))];
        if (after(length / 2 + half).x < after(length / 2 - half).x) line.reverse();
        const id = `map-ring-spine-${i}`;
        return (
          <g key={s.id}>
            <path id={id} d={line.map((p, k) => `${k ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("")} fill="none" />
            <text className="map-ring-label" fontSize={FONT} dy="0.35em">
              <textPath href={`#${id}`} startOffset="50%" textAnchor="middle">{text}</textPath>
            </text>
          </g>
        );
      })}
    </g>
  );
});
