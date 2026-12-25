// The rings of code a change reaches, drawn around its graph (see ringLayout.ts).
import { memo, useMemo } from "react";
import type { GraphDetail } from "./detailLayout";
import { LAND_TINT, nodeLabelWidth, sameBox, trim, type Box, type Frame } from "./mapGeometry";
import { filesIn, reachedFrom, ringLayoutOf, ringTracks, type RingLayout, type RingSlice } from "./ringLayout";

/** How strongly each ring is drawn: the further out, the weaker the claim. */
const FADE = [0.42, 0.27, 0.15];
/** The same for sectors drawn to scale, which are mostly thin and lie on grey. */
const SCALED_FADE = [0.95, 0.6, 0.35];
/** And for the grey. */
const GREY_FADE = [0.26, 0.16, 0.09];
/** The narrowest a sector is drawn, in pixels: one file of thousands would hardly show. */
const MIN_SECTOR = 1;
const LINK_FADE = [0.85, 0.6, 0.4];

interface Props {
  frame: Frame;
  scale: number;
  /** The node or region the panel is open on. */
  selectedNodeId?: string | null;
  /** The slice whose card is open. */
  picked: string | null;
}

/** Whether a graph sits where it did. `frames` is rebuilt on every frame of a pan, so by the
 *  fields read here and not by identity, as MapBlob and MapLabels compare theirs. */
const sameFrame = (a: Frame, b: Frame) =>
  a.detail === b.detail && a.x === b.x && a.y === b.y && a.fit === b.fit && a.dcx === b.dcx && a.dcy === b.dcy;

const litPlaces = (s: RingSlice, reached: Set<string> | null) => (reached ? s.places.filter((p) => reached.has(p.id)) : s.places);

/** The tracks out from what is selected. Laid once, as only their width follows the zoom. */
function RingTracks({ detail, rings, nodeId, px }: { detail: GraphDetail; rings: RingLayout; nodeId: string; px: number }) {
  const tracks = useMemo(() => ringTracks(detail, rings, reachedFrom(detail, nodeId)!, nodeId), [detail, rings, nodeId]);
  return tracks.map((t) => (
    // Never so wide that two side by side run together.
    <path key={t.id} className="map-ring-link" d={t.d} fill="none" stroke={LAND_TINT} strokeOpacity={LINK_FADE[t.ring - 1]}
          strokeLinejoin="round" strokeWidth={Math.min(1.75 * px, t.apart * 0.6)} />
  ));
}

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
      {rings.scaled && rings.rings.map((r) => (
        <path key={r.ring} className="map-ring" d={r.d} fillRule="evenodd" fillOpacity={GREY_FADE[r.ring - 1]} />
      ))}
      {slices.map((s) => {
        const lit = litPlaces(s, reached);
        const fade = (rings.scaled ? SCALED_FADE : FADE)[s.ring - 1];
        const all = s.sector(filesIn(s.places), MIN_SECTOR * px);
        // To scale, what is selected colours only the files it reaches itself.
        const part = rings.scaled && lit.length > 0 && lit.length < s.places.length;
        return (
          <g key={s.id}>
            {part && <path d={all} fillRule="evenodd" fill={LAND_TINT} fillOpacity={fade * 0.2} />}
            <path data-ring={s.ring} d={part ? s.sector(filesIn(lit), MIN_SECTOR * px) : all} fillRule="evenodd"
                  className={`map-ring-slice${rings.scaled ? " map-ring-slice--scaled" : ""}${lit.length ? "" : " map-ring-slice--off"}${lit.length && picked === s.id ? " map-ring-slice--picked" : ""}`}
                  fill={LAND_TINT} fillOpacity={fade * (lit.length ? 1 : 0.2)} strokeWidth={2 * px} />
          </g>
        );
      })}
      {selectedNodeId && <RingTracks detail={detail} rings={rings} nodeId={selectedNodeId} px={px} />}
    </g>
  );
}, (a, b) => a.scale === b.scale && a.selectedNodeId === b.selectedNodeId && a.picked === b.picked && sameFrame(a.frame, b.frame));

const FONT = 11;
/** Fewer letters of a folder than this say nothing. */
const MIN_LETTERS = 6;
const ownName = (label: string) => label.replace(/^[^/]+\/(?=.)/, "");

/** Their names, at one size on screen, each written along its slice and cut to fit it. One
 *  with no room for a name is left without, and gets it closer in; so is one that would print
 *  under a graph's name. */
export const MapRingLabels = memo(function MapRingLabels({ frame, scale, selectedNodeId, titles }: Omit<Props, "picked"> & {
  /** Where the graphs' names are, in the space these are laid out in. */
  titles: Box[];
}) {
  const { detail, x, y, fit, dcx, dcy } = frame;
  const rings = detail && ringLayoutOf(detail);
  if (!detail || !rings) return null;
  const reached = reachedFrom(detail, selectedNodeId);
  return (
    <g className="map-ring-labels">
      {rings.slices.map((s, i) => {
        const n = litPlaces(s, reached).length;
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
        const under = line.filter((_, k) => Math.abs(lengths[k] - length / 2) <= half).concat(after(length / 2 - half), after(length / 2 + half));
        if (titles.some((t) => under.some((p) => p.x > t.x0 - FONT / 2 && p.x < t.x1 + FONT / 2 && p.y > t.y0 - FONT / 2 && p.y < t.y1 + FONT / 2))) return null;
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
}, (a, b) => a.scale === b.scale && a.selectedNodeId === b.selectedNodeId && sameFrame(a.frame, b.frame)
  && a.titles.length === b.titles.length && a.titles.every((t, i) => sameBox(t, b.titles[i])));
