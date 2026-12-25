// How the screen divides between the map and the reading panel, and what the tab
// remembers of both across a reload.
import { clamp, MAX_SCALE, MIN_SCALE, type Transform } from "./mapGeometry";

// The panel overlays the map's left edge rather than shrinking the canvas, so the terrain
// stays continuous underneath it. Everything that needs to know where the map is actually
// VISIBLE (the region labels, where a focused node gets centred) works from the insets
// here instead of the raw viewport. MapView writes the same numbers to `--map-panel-w` and
// `--map-inset-l`, so the CSS and the camera cannot disagree about where the map starts.

/** Wide enough for a diff line of 80 columns, the common limit code is formatted to
 *  (Prettier's default, PEP 8's 79): 80 characters and the sign gutter at the code's
 *  14.4px mono, the line's padding, and the section's margins come to just under 800px. */
const PANEL_MAX = 800;
/** The share of the screen it may take to get there, which leaves the map 40%. */
const PANEL_VW = 0.6;
/** How narrow the reading column may get before its share of the screen stops being readable —
 *  a physical floor in pixels, not a share, because the prose is sized against its own
 *  container (see the `--map-panel-w` note in MapView.css) and a share that is
 *  comfortable on a 27" screen is a cramped column on a laptop. */
const PANEL_MIN_PX = 340;

/** On a phone the panel is a sheet along the bottom: two thirds of the screen once
 *  something is selected, which leaves enough map to see where you are and enough sheet to
 *  read a stretch of the column without swiping up for it. */
const MOBILE_PEEK_VH = 2 / 3;
/** How far a tiny viewport may shrink that. */
const SHEET_MIN_PX = 180;

/** Which of the map's two panes are on screen: "map" is the panel put away, "split" is
 *  both side by side (or stacked, on a phone), "text" is a phone's sheet at full height,
 *  which desktop never reaches. */
export type MapSplit = "map" | "split" | "text";

export interface Panes {
  /** The panel's width beside the map, and the sheet's height on a phone. */
  panelPx: number;
  sheetPx: number;
  /** How much of the map's left and bottom edges they cover right now. */
  insetLeft: number;
  insetBottom: number;
}

export function panesFor(
  viewport: { w: number; h: number }, isMobile: boolean, open: boolean, split: MapSplit,
): Panes {
  const panelPx = Math.max(PANEL_MIN_PX, Math.min(PANEL_MAX, viewport.w * PANEL_VW));
  // At full height the sheet is the WHOLE screen, the way Google Maps' own detail page
  // replaces the map rather than leaving a strip of it showing.
  const sheetPx = split === "text" ? viewport.h : Math.max(SHEET_MIN_PX, viewport.h * MOBILE_PEEK_VH);
  const shown = open && split !== "map";
  return {
    panelPx,
    sheetPx,
    insetLeft: shown && !isMobile ? panelPx : 0,
    insetBottom: shown && isMobile ? sheetPx : 0,
  };
}

/** Which panes are shown, remembered for the tab rather than per graph: the map is one
 *  surface you move around in, and re-deciding this at every graph would be the opposite
 *  of a map. */
const SPLIT_KEY = "map-split";
/** Where the camera was, so a reload puts the reader back where they were standing
 *  rather than at the opening fit. Session-scoped like the split: it is about this visit,
 *  not a preference. */
const CAMERA_KEY = "map-camera";

export function readSplit(): MapSplit {
  try {
    const { state } = JSON.parse(sessionStorage.getItem(SPLIT_KEY) ?? "{}") as { state?: unknown };
    if (state === "map" || state === "split" || state === "text") return state;
  } catch { /* fall through to the default */ }
  return "split";
}

export function saveSplit(state: MapSplit): void {
  try {
    sessionStorage.setItem(SPLIT_KEY, JSON.stringify({ state }));
  } catch { /* as in saveCamera: blocked storage must not take the page down */ }
}

export function readCamera(): Transform | null {
  try {
    const saved = sessionStorage.getItem(CAMERA_KEY);
    if (!saved) return null;
    const t = JSON.parse(saved) as Partial<Transform>;
    if (typeof t.x !== "number" || typeof t.y !== "number" || typeof t.scale !== "number") return null;
    if (!Number.isFinite(t.x) || !Number.isFinite(t.y) || !Number.isFinite(t.scale) || t.scale <= 0) return null;
    return { x: t.x, y: t.y, scale: clamp(t.scale, MIN_SCALE, MAX_SCALE) };
  } catch {
    return null;
  }
}

export function saveCamera(transform: Transform): void {
  try {
    sessionStorage.setItem(CAMERA_KEY, JSON.stringify(transform));
  } catch { /* a full or blocked store is not worth failing a render over */ }
}
