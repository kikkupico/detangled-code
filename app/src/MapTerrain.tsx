// The map itself: the grid, every graph on screen, and their labels over them.
import { useMemo } from "react";
import MapBlob from "./MapBlob";
import type { MapSelection } from "./MapDetails";
import { GRID_ANGLE, type Box, type Frame, type TitlePlacement, type Transform } from "./mapGeometry";
import MapLabels from "./MapLabels";
import { MapRingLabels, MapRings } from "./MapRings";
import { gridPitch } from "./mapScene";

interface Props {
  frames: Frame[];
  titles: Map<string, TitlePlacement>;
  titleSeeds: Map<string, Box>;
  transform: Transform;
  cullRect: Box | null;
  selection: MapSelection | null;
  /** What the pointer is over, down to the region or node. */
  hovered: MapSelection | null;
  /** Set while the open graph's rings are on: which of their slices has its card open. */
  rings: { picked: string | null } | null;
}

export default function MapTerrain({ frames, titles, titleSeeds, transform, cullRect, selection, hovered, rings }: Props) {
  const ringed = rings && selection ? frames.find((f) => f.entry.id === selection.entryId) : undefined;
  const gridPx = useMemo(() => gridPitch(transform.scale), [transform.scale]);
  const gridTransform = `translate(${transform.x} ${transform.y}) rotate(${GRID_ANGLE})`;

  return (
    <svg className="map-svg" width="100%" height="100%">
      <defs>
        {/* Two pitches, minor and every fifth line, for the depth a single-weight
            grid never has. Both are pure texture — deliberately near the floor of
            visibility so they read as ground, not as content. */}
        <pattern id="map-grid-minor" width={gridPx} height={gridPx} patternUnits="userSpaceOnUse" patternTransform={gridTransform}>
          <path className="map-grid-line" d={`M ${gridPx} 0 L 0 0 L 0 ${gridPx}`} fill="none" />
        </pattern>
        <pattern id="map-grid-major" width={gridPx * 5} height={gridPx * 5} patternUnits="userSpaceOnUse" patternTransform={gridTransform}>
          <path className="map-grid-line map-grid-line--major" d={`M ${gridPx * 5} 0 L 0 0 L 0 ${gridPx * 5}`} fill="none" />
        </pattern>
      </defs>
      <rect className="map-ground map-ground--minor" width="100%" height="100%" fill="url(#map-grid-minor)" />
      <rect className="map-ground map-ground--major" width="100%" height="100%" fill="url(#map-grid-major)" />

      {/* One group carries the camera's TRANSLATE, and everything that moves with the
          map hangs off it — the terrain below, and the labels over it.

          That is the whole trick behind panning being cheap. Inside this group nothing
          knows where the camera is pointed: the geometry is in world coordinates, and
          the labels are in screen coordinates with the translate taken back out (see
          MapLabels). So a drag rewrites ONE attribute — this one — and the memos on
          both children see identical props and skip. Before, every blob, ribbon, disc,
          glyph and label was reconciled sixty times a second for a gesture that moved
          all of them by the same two numbers. */}
      <g className="map-world" transform={`translate(${transform.x}, ${transform.y})`}>
        {/* Geometry, in world space. */}
        <g className="map-terrain" transform={`scale(${transform.scale})`}>
          {ringed && <MapRings frame={ringed} scale={transform.scale} selectedNodeId={selection?.nodeId} picked={rings!.picked} />}
          {frames.map((f) => (
            <MapBlob
              key={f.entry.id}
              frame={f}
              scale={transform.scale}
              view={cullRect}
              hovered={hovered?.entryId === f.entry.id}
              hoveredNodeId={hovered?.entryId === f.entry.id ? hovered.nodeId : null}
              faded={Boolean(selection) && selection?.entryId !== f.entry.id}
              selectedNodeId={selection?.entryId === f.entry.id ? selection.nodeId : undefined}
            />
          ))}
        </g>

        {/* Labels, at constant size. Text on a map holds its size as you zoom — it's
            chrome over the terrain, not part of it — so it's projected here rather
            than counter-scaled inside the scaled group above. */}
        <g className="map-labels">
          {ringed && <MapRingLabels frame={ringed} scale={transform.scale} selectedNodeId={selection?.nodeId} titles={[...titleSeeds.values()]} />}
          {frames.map((f) => (
            <MapLabels
              key={f.entry.id}
              frame={f}
              scale={transform.scale}
              view={cullRect}
              titleSeed={titleSeeds.get(f.entry.id) ?? null}
              faded={Boolean(selection) && selection?.entryId !== f.entry.id}
              selectedNodeId={selection?.entryId === f.entry.id ? selection.nodeId : undefined}
            />
          ))}
        </g>
      </g>

      {/* Graph names, alone in true screen space. Unlike every other label they are
          pinned to the viewport once the reader is inside a graph — the name sticks to
          the top edge as the terrain scrolls past under it — so a name genuinely does
          move relative to the map, and it cannot live in the translated group above.
          There is one per graph on screen, which is why keeping them out of the memo
          costs nothing. */}
      <g className="map-labels">
        {frames.map((f) => {
          const t = titles.get(f.entry.id);
          if (!t) return null;
          return (
            <text
              key={f.entry.id}
              className="map-blob-label"
              x={t.x}
              y={t.y}
              textAnchor="middle"
              fontSize={t.fontSize}
              opacity={t.opacity}
            >
              {t.text}
            </text>
          );
        })}
      </g>
    </svg>
  );
}
