// The corner the map keeps for its own controls, and nothing else.

interface Props {
  /** A phone's sheet is up, so the corner sits above it. */
  abovePanel: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  /** Frame the open graph. */
  onFit: () => void;
  onWholeMap: () => void;
  /** The rings of code the open graph reaches; missing when it has none to show. */
  rings?: { on: boolean; onToggle: () => void };
}

export default function MapControls({ abovePanel, onZoomIn, onZoomOut, onFit, onWholeMap, rings }: Props) {
  return (
    <div className={`map-bottom-right${abovePanel ? " map-bottom-right--above-panel" : ""}`}>
      <div className="map-floating-controls ambient amb-elevation-3 elevation-3" role="toolbar" aria-label="Map zoom and navigation controls">
        {rings && (
          <>
            <button className="map-control-btn" onClick={rings.onToggle} aria-pressed={rings.on}
                    title={rings.on ? "Hide the code this change reaches" : "Show the code this change reaches"} aria-label="Code this change reaches">
              <svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6">
                <circle cx="10" cy="10" r="2" fill="currentColor" />
                <circle cx="10" cy="10" r="5" strokeOpacity="0.8" />
                <circle cx="10" cy="10" r="8.2" strokeOpacity="0.45" />
              </svg>
            </button>
            <div className="map-control-divider" />
          </>
        )}
        <button className="map-control-btn" onClick={onZoomIn} title="Zoom in" aria-label="Zoom in">
          <svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <line x1="10" y1="4" x2="10" y2="16" />
            <line x1="4" y1="10" x2="16" y2="10" />
          </svg>
        </button>
        <div className="map-control-divider" />
        <button className="map-control-btn" onClick={onZoomOut} title="Zoom out" aria-label="Zoom out">
          <svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <line x1="4" y1="10" x2="16" y2="10" />
          </svg>
        </button>
        <div className="map-control-divider" />
        <button className="map-control-btn" onClick={onFit} title="Show the whole pull request" aria-label="Fit to screen">
          <svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 7V3h4" />
            <path d="M17 7V3h-4" />
            <path d="M3 13v4h4" />
            <path d="M17 13v4h-4" />
          </svg>
        </button>
        <div className="map-control-divider" />
        {/* Zoom to world. The opening view was computed once on mount and then
            unreachable — "fit to screen" frames the graph you are on, not the library —
            so getting back out to everything meant twenty wheel ticks. */}
        <button className="map-control-btn" onClick={onWholeMap} title="Show all graphs" aria-label="Show all graphs">
          <svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="10" cy="10" r="7" />
            <ellipse cx="10" cy="10" rx="3" ry="7" />
            <line x1="3" y1="10" x2="17" y2="10" />
          </svg>
        </button>
      </div>
    </div>
  );
}
