import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadPriorityMapEntries, loadRemainingMapEntries, localMapEntry, type MapEntry } from "./mapData";
import { api, ApiError, hasApi, parsePrRef } from "./api";
import { saveLocalGraph, StorageQuotaError } from "./storage";
import { getDetail, requestDetail, requestNodeIndex, getNodeIndex, nodeIndexSettled, clearDetail, type IndexedNode } from "./graphDetail";
import MapDetails, { type MapSelection } from "./MapDetails";
import MapSearch, { type PrHit, type SearchHit, type SearchSection } from "./MapSearch";
import MapMenu from "./MapMenu";
import MapBlob from "./MapBlob";
import MapLabels from "./MapLabels";
import { useMapCamera } from "./useMapCamera";
import {
  clamp, DETAIL_FROM_PX, emojiPxFor, fitOf, GRID_ANGLE, GRID_BASE, GRID_TARGET_PX,
  GROUPS_FROM_PX, GROUPS_TO_PX, labelWidth, MAX_SCALE, MIN_SCALE, NODES_FROM_PX, NODES_TO_PX,
  OPEN_MAX_FOOTPRINT, overlaps, packEntries, pointInBlob, pointInPath, ramp, scaleForEmojiPx,
  titleFor,
  type Box, type Frame, type TitlePlacement, type Transform,
} from "./mapGeometry";
import { snippetAround } from "./search";
import { defaultTourId, tourStops, tourTitle } from "./tours";
import { buildMemberOf } from "./viewGraph";
import { isLite } from "./perf";

import "./MapView.css";

interface Props {
  /** Where the map was pointed when this route was entered, out of the URL. A graph, and
   *  optionally a node or region inside it. */
  initialSelection?: { entryId: string; nodeId: string | null } | null;
  /** Report where the map is now pointed, so the route can carry it. `push` is set for a
   *  move the reader chose deliberately — a blob, a search result — and left off for one
   *  that merely followed something else, so Back walks the reading path rather than
   *  every camera move. */
  onSelectionChange?: (sel: { entryId: string; nodeId: string | null } | null, push: boolean) => void;
}

/** The details panel overlays the map's left edge rather than shrinking the canvas, so
 *  the terrain stays continuous underneath it. Everything that needs to know where the
 *  map is actually VISIBLE — the region labels, and where a focused node gets centred —
 *  works from the panel's width instead of the raw viewport.
 *
 *  There is no divider to drag any more — the panel opens at exactly one width, half the
 *  screen up to a ceiling sized for reading and down to a floor sized to stay legible.
 *  The render writes that number to `--map-panel-w` (and `--map-inset-l`) and the camera
 *  reads the same number from `insetLeft`, so the CSS and the camera cannot disagree
 *  about where the map starts. Anything computing an inset outside the render must read
 *  it back from `insetRef` rather than recomputing it from these constants. */
/** Mirrored by `--map-panel-w` in MapView.css. Wide enough for a diff line of 80
 *  columns, the common limit code is formatted to (Prettier's default, PEP 8's 79): 80
 *  characters and the sign gutter at the code's 14.4px mono, the line's padding, and the
 *  section's margins come to just under 800px. */
const PANEL_MAX = 800;
/** The share of the screen it may take to get there, which leaves the map 40%. */
const PANEL_VW = 0.6;
/** How narrow the reading column may get before its share of the screen stops being readable —
 *  a physical floor in pixels, not a share, because the prose is sized against its own
 *  container (see the `--map-panel-w` note in MapView.css) and a share that is
 *  comfortable on a 27" screen is a cramped column on a laptop. */
const PANEL_MIN_PX = 340;
const panelWidth = (viewportW: number) => Math.max(PANEL_MIN_PX, Math.min(PANEL_MAX, viewportW * PANEL_VW));

const PANEL_MAX_H = 540;
const PANEL_VH = 0.58;
const panelHeight = (viewportH: number) => Math.min(PANEL_MAX_H, viewportH * PANEL_VH);

const MAP_MIN_PX = 120;

/** The sheet's floor on a phone, where the bottom sheet has no seam or drag of its own —
 *  it opens straight to its one "peek" height (see `mobilePeekPx`) or all the way to
 *  "full" (the whole screen — see the sheetPx ternary below), and this is only how far a
 *  genuinely tiny viewport is still allowed to shrink that peek. */
const SHEET_MIN_PX = 180;
/** The sheet's other state on a phone: two thirds of the screen once something is
 *  selected, leaving the map the top third: enough map to see where you are, and enough
 *  sheet to read a stretch of the column without swiping up for it. Tapping the sheet is what gets to "full" from here (see
 *  MapDetails' `sheetState`); there is no dragging or in-between size to remember, so —
 *  unlike the desktop panel's width — nothing about this height is ever saved. */
const MOBILE_PEEK_VH = 2 / 3;
function mobilePeekPx(viewportH: number): number {
  return Math.max(SHEET_MIN_PX, viewportH * MOBILE_PEEK_VH);
}

/** Which of the map's two panes are on screen: "map" is the panel put away, "split" is
 *  both side by side (or stacked, on a phone), "text" is a phone's sheet at full height —
 *  desktop never reaches "text" any more, with no seam left to drag it there. */
export type MapSplit = "map" | "split" | "text";

/** Pane arrangement, remembered for the tab. Not per graph, unlike the explore route's:
 *  the map is one surface you move around in, and re-deciding this at every graph would
 *  be the opposite of a map. Neither pane is resizable any more — no seam left to drag on
 *  either platform — so this is only ever "map" (collapsed), "split" (both), or "text"
 *  (a phone's sheet at full height); nothing about width or height needs saving with it. */
const SPLIT_KEY = "map-split";
/** Where the camera was, so a reload puts the reader back where they were standing
 *  rather than at the opening fit. Session-scoped like the split: it is about this visit,
 *  not a preference. */
const CAMERA_KEY = "map-camera";

function readSplit(): { state: MapSplit } {
  try {
    const saved = sessionStorage.getItem(SPLIT_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as { state?: MapSplit };
      const state = parsed.state === "map" || parsed.state === "split" || parsed.state === "text" ? parsed.state : "split";
      return { state };
    }
  } catch { /* fall through to the default */ }
  return { state: "split" };
}

// Where tests go in a reading order: after everything else, or each beside the code it
// exercises. A preference of the reader's rather than of any one graph, so it outlives
// the session; tests last unless they have said otherwise.
const TESTS_LAST_KEY = "detangled-tests-last";

function readTestsLast(): boolean {
  try {
    return localStorage.getItem(TESTS_LAST_KEY) !== "false";
  } catch {
    return true;
  }
}

function readCamera(): Transform | null {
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

// How much of the search index reaches the list. Caps rather than a scroll of everything:
// a one-letter query matches most of a library, and a list you have to read is not a
// search result.
const MAX_GRAPH_HITS = 6;
const MAX_NODE_HITS = 24;
const MAX_HITS_PER_GRAPH = 5;
/** The graph being read gets a wider allowance than the rest: it is the one the reader
 *  can already see, so "where else does this come up in here" is the question the box is
 *  most often being asked. */
const MAX_HITS_IN_CURRENT_GRAPH = 10;
/** How many graphs the empty box offers before anything has been typed. */
const MAX_SUGGESTIONS = 5;

/** Prose is searched only from this many characters on. One or two letters appear in
 *  nearly every paragraph in the library, and a list of everything is not a search
 *  result — titles still match from the first keystroke. */
const MIN_TEXT_QUERY = 3;
/** The band a body-only match lands in: below every title match, since a node whose NAME
 *  matches is what someone typing a name meant. */
const TEXT_RANK = 10;

/** Rank of `text` against a lowercased query: an exact prefix beats a word start beats a
 *  match anywhere, and shorter titles win ties. -1 when it doesn't match at all. What
 *  keeps "Alpha" above "The Alpha Particle Problem" for the query "alpha". */
function rankOf(text: string, q: string): number {
  const t = text.toLowerCase();
  const at = t.indexOf(q);
  if (at < 0) return -1;
  if (at === 0) return 0;
  return /\s|[-—:(]/.test(t[at - 1]) ? 1 : 2;
}

/** Rank of an indexed node against a lowercased query: its title, on rankOf's bands, and
 *  failing that the words in its body. Full text rather than titles alone because the
 *  thing a reader half remembers is usually a phrase from the prose, not the heading it
 *  sat under. -1 when neither matches. */
function rankNode(n: IndexedNode, q: string): number {
  const titleRank = rankOf(n.title, q);
  if (titleRank >= 0) return titleRank;
  if (q.length < MIN_TEXT_QUERY) return -1;
  return n.lower.includes(q) ? TEXT_RANK : -1;
}

/** A tour being stepped through: which graph, which stops, and where in them. */
interface ActiveTour {
  entryId: string;
  tourId?: string;
  title: string;
  stops: string[];
  index: number;
}

export default function MapView({
  initialSelection = null,
  onSelectionChange,
}: Props) {
  const [entries, setEntries] = useState<MapEntry[]>([]);
  const [recentId, setRecentId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const loadedIdsRef = useRef<Set<string>>(new Set());
  const initialScaleRef = useRef<number | null>(null);
  const tier1LoadedRef = useRef(false);
  const tier2LoadedRef = useRef(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 0,
    h: typeof window !== "undefined" ? window.innerHeight : 0,
  }));
  const hasFitRef = useRef(false);

  // The gesture handlers the camera hands back are stable, so the tap and grab it reports
  // are routed through refs rather than named as dependencies. Assigned below, once the
  // things they call exist.
  const onTapRef = useRef<(x: number, y: number) => void>(() => {});
  const onGrabRef = useRef<() => void>(() => {});
  const onHoverRef = useRef<(x: number, y: number) => void>(() => {});
  const camera = useMapCamera(containerRef, {
    onTap: (x, y) => onTapRef.current(x, y),
    onGrab: () => onGrabRef.current(),
    onHover: (x, y) => onHoverRef.current(x, y),
  });
  const { transform, transformRef, jumpTo, flyTo, zoomAbout, dragging } = camera;

  const [query, setQuery] = useState("");
  // Node titles are indexed only once the reader actually reaches for the search box:
  // it's one fetch per graph, and a reader who never searches should never pay for it.
  const [searchEngaged, setSearchEngaged] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  /** What the pointer is over INSIDE the hovered graph — a region or a node. The rim that
   *  used to mark a selection now follows the pointer instead (see MapBlob), and this is
   *  what tells it which shape to draw. hitTest already works this out to decide what a
   *  click would open; hovering just keeps the answer. */
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  /** Where the pointer last was, so the answer above can be asked again when the map moves
   *  under a pointer that hasn't. Zooming with the wheel fires no pointer event at all, so
   *  without this a rim taken at overview altitude — where there is nothing under the
   *  cursor but the whole landmass — stays wrapped around the graph for the entire descent
   *  through the regions it should have moved on to. */
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  // Bumped when a detail load settles — the detail cache lives outside React (it holds
  // decrypted titles and must not survive a viewer change), so this is what tells the
  // render pass to look again.
  const [detailTick, setDetailTick] = useState(0);
  const [selection, setSelection] = useState<MapSelection | null>(null);
  // Set when something should be flown to as soon as everything it needs exists: a newly
  // created graph, which has no place in the pack at the moment it's asked for, or a
  // search result inside a graph whose interior hasn't been loaded yet.
  const [pendingFocus, setPendingFocus] = useState<MapSelection | null>(null);
  const [tour, setTour] = useState<ActiveTour | null>(null);
  const [testsLast, setTestsLast] = useState(readTestsLast);
  // Which panes are on screen, and how the width is split between them. The divider owns
  // both, the way it does on the explore route.
  // Read ONCE and split into the two pieces of state: they are one saved fact, and two
  // initializers parsing the same entry is two places for it to be decided.
  const [saved] = useState(readSplit);
  const [split, setSplit] = useState<MapSplit>(saved.state);
  /** True while "show all graphs" is still waiting for the outer tiers to arrive, and the
   *  framing should follow them out. */
  const [refitting, setRefitting] = useState(false);
  // Read by callbacks that must not change identity with every step of the tour.
  const tourRef = useRef<ActiveTour | null>(null);
  useEffect(() => { tourRef.current = tour; });
  useEffect(() => {
    let cancelled = false;
     
    setEntries([]);
    setLoaded(false);
    setRecentId(null);
    clearDetail();
    loadedIdsRef.current.clear();
    tier1LoadedRef.current = false;
    tier2LoadedRef.current = false;
    initialScaleRef.current = null;
    hasFitRef.current = false;

    // Load the graphs on this device
    void loadPriorityMapEntries((entry) => {
      if (cancelled) return;
      loadedIdsRef.current.add(entry.id);
      setEntries((prev) => [...prev.filter((e) => e.id !== entry.id), entry]);
    }).then(({ recentId: rId, loadedIds }) => {
      if (cancelled) return;
      setRecentId(rId);
      for (const id of loadedIds) loadedIdsRef.current.add(id);
      setLoaded(true);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => () => clearDetail(), []);

  // Viewport size drives both the initial fit and the per-frame cull, so it has to track
  // resizes rather than being read once.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setViewport({ w: rect.width, h: rect.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // On a narrow screen the panel docks to the bottom as a sheet, like Google Maps; on a
  // wide one it docks to the left edge. The map camera and overlays need to know how much
  // of each edge is covered.
  const isMobile = viewport.w > 0 ? viewport.w <= 768 : (typeof window !== "undefined" ? window.innerWidth <= 768 : false);
  const panelOpen = selection !== null;
  // The divider belongs to the reading column, so it appears with it — but not over a
  // create form, whose only pane is itself. It shows at every width now: on a narrow
  // screen it turns and becomes the seam ACROSS the top of the sheet, which is what the
  // explore route's divider has always done below its own breakpoint. The sheet used to
  // be a fixed 58vh with no way to grow it, no way to put it away without losing the
  // selection, and its tour transport on a floating bar of its own.
  const dividerOn = selection !== null;
  // The sheet at its full height, on a phone: the map underneath is not just covered but
  // entirely beside the point until the reader backs out of it, the way Google Maps'
  // detail page replaces the map screen rather than leaving a sliver of it in view. Both
  // the header (the search box would otherwise float above the sheet regardless of its
  // height, since it stacks above the sheet's own z-index) and the map canvas itself skip
  // rendering here, for that reason and to stop paying for a scene that cannot be seen.
  const mobileFull = isMobile && dividerOn && split === "text";
  // The column's one width, and the sheet's one height on a phone — neither pane is
  // resizable on either platform any more, so both are simple functions of the viewport
  // and which of "map" / "split" / "text" is current, nothing else.
  const panelPx = panelWidth(viewport.w);
  const sheetPx = !dividerOn ? panelHeight(viewport.h)
    // Full is the WHOLE screen on a phone — there is no seam of its own left to reserve
    // room for, and the map underneath is hidden outright (see the header and canvas
    // below), the way Google Maps' own full detail page replaces the map screen entirely
    // rather than leaving a strip of it showing.
    : split === "text" ? viewport.h
    : mobilePeekPx(viewport.h);
  const insetLeft = isMobile ? 0
    : dividerOn ? (split === "map" ? 0 : panelPx)
    : panelOpen ? panelPx : 0;
  const insetBottom = !isMobile ? 0
    : dividerOn ? (split === "map" ? 0 : sheetPx)
    : panelOpen ? panelHeight(viewport.h) : 0;
  // Read by anything computing a camera move outside the render pass, which must NOT
  // reconstruct an inset from the constants: a camera move started before this render
  // committed must still centre against whatever was actually on screen a moment ago.
  // Declared above every effect that reads it, so it is current by the time they run.
  const insetRef = useRef({ l: insetLeft, b: insetBottom });
  useEffect(() => { insetRef.current = { l: insetLeft, b: insetBottom }; });
  const viewportRef = useRef(viewport);
  useEffect(() => { viewportRef.current = viewport; });

  useEffect(() => {
    sessionStorage.setItem(SPLIT_KEY, JSON.stringify({ state: split }));
  }, [split]);

  // Mirrors `isMobile` into a ref so callbacks that must stay referentially stable (see
  // the note on focusEntity's identity below) can still read the current width class
  // without listing it as a dependency — read by `openColumn`'s decision below.
  const stackedRef = useRef(isMobile);
  useEffect(() => { stackedRef.current = isMobile; });

  // "text" is a phone state only — the whole-screen sheet. The split is remembered for
  // the TAB, though, not per layout, so a reader who was at full height on a narrow
  // window and then widened it (or rotated a tablet) arrives on the desktop layout in a
  // state it has no way to leave: nothing over there sets or clears "text", and while it
  // stands the Tether toggle stays hidden because `tetherAvailable` wants "split".
  // Coerced back the moment the layout is wide, which is exactly what "text" already
  // renders as over there anyway.
  useEffect(() => {
    if (!isMobile) setSplit((cur) => (cur === "text" ? "split" : cur));
  }, [isMobile]);

  // Picking a graph is asking to read it, so it brings the column back if it was put
  // away. Whether to show the column at all is a per-graph choice on the explore route;
  // here there is one surface and many graphs, and a collapsed column that stayed
  // collapsed would make every later click on the terrain do nothing visible.
  //
  // `fresh` is true wherever the caller had nothing selected a moment ago — a genuinely
  // closed panel, not the pane merely being tucked into "map" mid-session. On a phone
  // that always opens at the peek height rather than resuming whatever "full" a much
  // earlier read left behind: without it, tapping a pin after closing out of a
  // full-screen read would reopen the NEW graph already expanded, before its card has
  // even been seen.
  const openColumn = useCallback((fresh: boolean) => setSplit((cur) => {
    if (cur === "map") return "split";
    if (fresh && stackedRef.current) return "split";
    return cur;
  }), []);

  const placed = useMemo(() => packEntries(entries, recentId), [entries, recentId]);
  const q = query.trim().toLowerCase();

  // Every graph's searchable nodes — titles and prose — once the reader has reached for
  // the search box. This is the cheap projection (graphDetail.ts) — a parse and a strip,
  // no layout — precisely so that fanning it across the whole library doesn't stall the
  // box between keystrokes.
  useEffect(() => {
    if (!searchEngaged) return;
    for (const entry of entries) requestNodeIndex(entry, () => setDetailTick((n) => n + 1));
  }, [searchEngaged, entries]);

  /** The graph the panel is holding, which search treats as the near one — its hits sort
   *  above the rest of the library. Still set while the panel is collapsed: the reader
   *  put it away, they didn't leave it. */
  const currentId = selection?.entryId ?? null;

  // What the reader could go to: what the graph in front of them says, then the graphs
  // whose names match, then every other node whose title or prose does — each grouped
  // under the graph it lives in, the shape a map's place search takes.
  const sections = useMemo<SearchSection[] | null>(() => {
    void detailTick; // the node index lives outside React, like the details do

    // Nothing typed: offer somewhere to go rather than an empty shell. A map's search box
    // does this too — the places you keep and the places you were last are the two best
    // guesses anyone can make with no query at all. Only once the reader has actually
    // reached for the box, which is also what starts the rest of the library loading.
    if (!q) {
      if (!searchEngaged) return null;
      const out: SearchSection[] = [];
      const asHit = (e: MapEntry): SearchHit => ({ kind: "graph", entryId: e.id, nodeId: null, title: e.title, source: e.source });
      const recent = entries
        .filter((e) => e.recency > 0)
        .sort((a, b) => b.recency - a.recency)
        .slice(0, MAX_SUGGESTIONS);
      if (recent.length > 0) out.push({ key: "recent", label: "Recent", hits: recent.map(asHit) });
      return out.length > 0 ? out : null;
    }

    // A pull request named in the box — a GitHub URL or owner/name#123 — is offered first:
    // picking it fetches and analyses that PR and puts it on the map.
    const prRef = hasApi() ? parsePrRef(query) : null;
    const prSection: SearchSection[] = prRef
      ? [{ key: "pr", label: "Pull request", hits: [{ kind: "pr", entryId: `pr:${prRef.repo}#${prRef.number}`, nodeId: null, title: `Open ${prRef.repo}#${prRef.number}`, ...prRef }] }]
      : [];

    const graphHits = entries
      .map((e) => ({ e, rank: rankOf(e.title, q) }))
      .filter((r) => r.rank >= 0)
      .sort((a, b) => a.rank - b.rank || a.e.title.length - b.e.title.length)
      .slice(0, MAX_GRAPH_HITS)
      .map(({ e }): SearchHit => ({ kind: "graph", entryId: e.id, nodeId: null, title: e.title, source: e.source }));

    // Every node hit in the library, ranked against each other, and only THEN cut to the
    // budget. Spending the budget graph by graph in load order — which is what this did —
    // meant a weak "matched somewhere in the middle of a word" hit in the first graph
    // loaded could push an exact prefix match in the last one off the list entirely. The
    // per-graph cap survives so that one enormous graph can't fill the whole list.
    //
    // The graph on the panel sorts ahead of the rest whatever its hits rank: someone
    // searching while reading is usually searching what they are reading, and a weaker
    // match in the text beside them is still likelier to be the one they meant than a
    // stronger one in a graph they closed last week.
    const perGraph = new Map<string, number>();
    const nodeHits = entries
      .flatMap((e) => (getNodeIndex(e.id) ?? []).map((n) => ({ e, n, rank: rankNode(n, q) })))
      .filter((r) => r.rank >= 0)
      .sort((a, b) =>
        Number(b.e.id === currentId) - Number(a.e.id === currentId) ||
        a.rank - b.rank ||
        a.n.title.length - b.n.title.length)
      .filter((r) => {
        const cap = r.e.id === currentId ? MAX_HITS_IN_CURRENT_GRAPH : MAX_HITS_PER_GRAPH;
        const used = perGraph.get(r.e.id) ?? 0;
        if (used >= cap) return false;
        perGraph.set(r.e.id, used + 1);
        return true;
      })
      .slice(0, MAX_NODE_HITS);

    // Grouped under the graph each one lives in — the shape a map's place search takes —
    // with the graphs in the order their best hit came in.
    const byGraph = new Map<string, { entry: MapEntry; hits: SearchHit[] }>();
    for (const { e, n, rank } of nodeHits) {
      let bucket = byGraph.get(e.id);
      if (!bucket) { bucket = { entry: e, hits: [] }; byGraph.set(e.id, bucket); }
      // A title hit says what it is by its name; a body hit needs the words it was found
      // in, or the row is a title that doesn't contain anything you typed.
      const at = rank === TEXT_RANK ? n.lower.indexOf(q) : -1;
      bucket.hits.push({
        kind: "node",
        entryId: e.id,
        nodeId: n.id,
        title: n.title,
        emoji: n.emoji,
        snippet: at >= 0 ? snippetAround(n.text, at, q.length) : undefined,
      });
    }

    const nodeSections = [...byGraph].map(([id, bucket]): SearchSection => ({
      key: id,
      // Named for what it is rather than by title: the panel beside the list already says
      // which graph that is, and repeating the title there wastes the one line that could
      // tell the reader these hits are the near ones.
      label: id === currentId ? "In this graph" : bucket.entry.title,
      hits: bucket.hits,
    }));

    // What's under the reader's nose first, then the graphs themselves, then everywhere
    // else the words turned up.
    const out: SearchSection[] = [...prSection];
    if (nodeSections[0]?.key === currentId) out.push(nodeSections.shift()!);
    if (graphHits.length > 0) out.push({ key: "graphs", label: "Graphs", hits: graphHits });
    out.push(...nodeSections);
    return out;
  }, [q, query, entries, detailTick, searchEngaged, currentId]);

  // Search dims rather than removes non-matching blobs — pulling them out of `placed`
  // would repack the survivors and yank the camera's sense of "where things are";
  // dimming keeps every blob's position stable while still narrowing focus.
  //
  // A graph stays lit if the query found anything IN it, not just if its own name
  // matched: dimming the one graph a node search just found would be the search putting
  // out the light it was holding.
  //
  // Computed over the whole library rather than off the capped result list: the list is
  // capped because a list you have to read is not a search result, but the terrain has no
  // such limit, and a graph going dark because it was the seventh match would be a lie.
  const litIds = useMemo(() => {
    void detailTick;
    if (!q) return null;
    const ids = new Set<string>();
    for (const e of entries) {
      if (rankOf(e.title, q) >= 0) { ids.add(e.id); continue; }
      if (getNodeIndex(e.id)?.some((n) => rankNode(n, q) >= 0)) ids.add(e.id);
    }
    return ids;
  }, [q, entries, detailTick]);
  const matches = useCallback(
    (entry: MapEntry) => litIds === null || litIds.has(entry.id),
    [litIds],
  );
  const indexing = useMemo(() => {
    void detailTick; // settling an index is what bumps this; the index itself isn't state
    return searchEngaged ? entries.some((e) => !nodeIndexSettled(e.id)) : false;
  }, [searchEngaged, entries, detailTick]);
  const bounds = useMemo(() => {
    if (placed.length === 0) return { width: 0, height: 0, cx: 0, cy: 0 };
    // Half a footprint: x/y are blob CENTRES, so the content box ends at the far edge of
    // the last one, not a whole footprint past it.
    const minX = Math.min(...placed.map((p) => p.x - p.size / 2));
    const maxX = Math.max(...placed.map((p) => p.x + p.size / 2));
    const minY = Math.min(...placed.map((p) => p.y - p.size / 2));
    const maxY = Math.max(...placed.map((p) => p.y + p.size / 2));
    return {
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
    };
  }, [placed]);

  // Where the camera has to be to see the whole library at once. Pulled out of the mount
  // effect so the toolbar can ask for it too: the opening view was previously computed
  // once and then unreachable, and getting back to it meant twenty wheel ticks.
  const wholeMapTransform = useCallback((): Transform | null => {
    if (placed.length === 0) return null;
    const el = containerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    // Floor at MIN_SCALE rather than trusting the fit: with the footprints the zoom
    // tiers need, a map with many graphs is genuinely larger than any viewport, and an
    // unclamped fit would ask for a scale the camera can't hold.
    //
    // The ceiling is the interesting one. Fitting a lone small graph to the window would
    // open the map already inside it, groups showing — so the ceiling is whatever keeps
    // EVERY graph short of its own group reveal. However few graphs you have, the map
    // opens on the library and you fly in from there.
    const biggest = placed.reduce((a, b) => (b.size > a.size ? b : a));
    const scale = clamp(
      Math.min(rect.width / Math.max(1, bounds.width), rect.height / Math.max(1, bounds.height)) * 0.9,
      MIN_SCALE,
      Math.min(
        OPEN_MAX_FOOTPRINT / biggest.size,
        scaleForEmojiPx(GROUPS_FROM_PX * 0.9, biggest.size, biggest.entry.span),
      ),
    );
    // Centred on the middle of the pack, which lands the recent graph at screen centre.
    return {
      x: rect.width / 2 - bounds.cx * scale,
      y: rect.height / 2 - bounds.cy * scale,
      scale,
    };
  }, [placed, bounds]);

  // Fit the whole pack once, the first time there's something to fit — later entries
  // streaming in don't re-fit (that would yank the camera out from under a reader who's
  // already started panning around). A camera saved earlier in the session wins over the
  // fit: a reload should put the reader back where they were standing, and only the
  // scale the fit WOULD have chosen is kept, as the reference the lazy-load tiers
  // measure "has the reader zoomed out" against.
  useEffect(() => {
    if (hasFitRef.current || placed.length === 0) return;
    const fit = wholeMapTransform();
    if (!fit) return;
    initialScaleRef.current = fit.scale;
    hasFitRef.current = true;
    // A URL that names a place beats a remembered camera: the route is about to fly there
    // anyway, and starting from where the last visit happened to end would make that one
    // flight into two.
    const resumed = initialSelection ? null : readCamera();
    jumpTo(resumed ?? fit);
  }, [placed, wholeMapTransform, jumpTo, initialSelection]);

  // Remember where the camera is, so a reload resumes rather than restarts. Written on a
  // trailing timer: the camera moves sixty times a second during a flight, and a
  // sessionStorage write per frame is a write per frame.
  useEffect(() => {
    if (!hasFitRef.current) return;
    const handle = window.setTimeout(() => {
      try {
        sessionStorage.setItem(CAMERA_KEY, JSON.stringify(transform));
      } catch { /* a full or blocked store is not worth failing a render over */ }
    }, 350);
    return () => window.clearTimeout(handle);
  }, [transform]);

  // Progressive lazy-loading: as the user zooms out or engages search, load remaining graphs
  useEffect(() => {
    if (!initialScaleRef.current || !loaded) return;
    const initialScale = initialScaleRef.current;

    // Search engages immediate load of all remaining graphs for complete indexing
    if (searchEngaged) {
      if (!tier1LoadedRef.current || !tier2LoadedRef.current) {
        tier1LoadedRef.current = true;
        tier2LoadedRef.current = true;
        void loadRemainingMapEntries((entry) => {
          loadedIdsRef.current.add(entry.id);
          setEntries((prev) => [...prev.filter((e) => e.id !== entry.id), entry]);
        }, loadedIdsRef.current, "all");
      }
      return;
    }

    // Zooming out: Tier 1 (user's library: remaining local & cloud)
    if (transform.scale < initialScale * 0.88 && !tier1LoadedRef.current) {
      tier1LoadedRef.current = true;
      void loadRemainingMapEntries((entry) => {
        loadedIdsRef.current.add(entry.id);
        setEntries((prev) => [...prev.filter((e) => e.id !== entry.id), entry]);
      }, loadedIdsRef.current, "library");
    }

    // Zooming out further: Tier 2 (visited shared graphs & curated demo graphs)
    if (transform.scale < initialScale * 0.65 && !tier2LoadedRef.current) {
      tier2LoadedRef.current = true;
      void loadRemainingMapEntries((entry) => {
        loadedIdsRef.current.add(entry.id);
        setEntries((prev) => [...prev.filter((e) => e.id !== entry.id), entry]);
      }, loadedIdsRef.current, "all");
    }
  }, [transform.scale, loaded, searchEngaged]);

  // Everything the camera decides about each graph this frame: which tier it's in, and
  // whether it's on screen at all. Off-screen graphs are dropped entirely — at the zoom
  // where nodes are drawn, that's the difference between rendering one graph's interior
  // and every graph's.
  const frames = useMemo<Frame[]>(() => {
    void detailTick; // detail lives outside React; this is the dependency that re-reads it
    // How far off screen a graph is still drawn. The margin is there so a graph slides in
    // already painted instead of popping in at the edge; on the cheap tier it shrinks,
    // because the graphs it buys are — by definition — ones the reader cannot see, and at
    // node zoom each of them is a full interior being drawn for nobody.
    const margin = isLite() ? 60 : 200;
    const out: Frame[] = [];
    for (const p of placed) {
      const screenSize = p.size * transform.scale;
      const sx = transform.x + p.x * transform.scale;
      const sy = transform.y + p.y * transform.scale;
      const half = screenSize / 2;
      if (sx + half < -margin || sx - half > viewport.w + margin) continue;
      if (sy + half < -margin || sy - half > viewport.h + margin) continue;
      const detail = getDetail(p.entry.id);
      const fit = fitOf(p.size, detail);
      // Before the detail arrives, the cached shape's own span stands in — it is measured
      // over the same layout of the same nodes (mapData.ts), so the prefetch gate below
      // and the reveals above are reading one number, not two that could disagree at the
      // moment detail lands.
      const emojiPx = emojiPxFor(screenSize, fit.span || p.entry.span);
      out.push({
        ...p,
        detail,
        screenSize,
        groupAlpha: detail ? ramp(emojiPx, GROUPS_FROM_PX, GROUPS_TO_PX) : 0,
        nodeAlpha: detail ? ramp(emojiPx, NODES_FROM_PX, NODES_TO_PX) : 0,
        ...fit,
        emojiPx,
        dimmed: !matches(p.entry),
      });
    }
    return out;
  }, [placed, transform, viewport, matches, detailTick]);

  // Read by the hit test, which runs from a pointer event rather than from a render and
  // must not pin the frames of the render that installed its handler.
  const framesRef = useRef<Frame[]>(frames);
  useEffect(() => { framesRef.current = frames; });

  // Graph names are thinned against each other the way a map thins its place names:
  // the biggest region on screen claims its patch first, and a name that would print on
  // top of one already placed is dropped rather than overlapped. Zooming in spreads the
  // blobs apart and the dropped names come back on their own.
  const titles = useMemo(() => {
    const out = new Map<string, TitlePlacement>();
    const taken: Box[] = [];
    for (const f of [...frames].sort((a, b) => b.screenSize - a.screenSize)) {
      if (f.dimmed) continue;
      const t = titleFor(f, transform, viewport, insetLeft);
      if (!t) continue;
      const w = labelWidth(t.text, t.fontSize) / 2;
      const box = { x0: t.x - w, y0: t.y - t.fontSize * 0.7, x1: t.x + w, y1: t.y + t.fontSize * 0.7 };
      if (taken.some((b) => overlaps(b, box))) continue;
      taken.push(box);
      out.set(f.entry.id, t);
    }
    return out;
  }, [frames, transform, viewport, insetLeft]);

  // What part of the world is worth drawing, in world coordinates — and, crucially,
  // SNAPPED, so it holds still while the camera moves inside it.
  //
  // Culling whole graphs (see `frames`) stops being enough the moment the reader is
  // inside one. At reading zoom a 300-node graph puts every one of its nodes, labels and
  // edges in the document while about one in twenty is on screen; the rest are painted,
  // composited and reconciled for nobody. But a cull rectangle read straight off the
  // camera changes on every frame of a pan, which would undo the memos that make panning
  // cheap in the first place.
  //
  // So it is quantised to a grid of quarter-screens and padded by one cell. The rectangle
  // is then the same object-by-value for a quarter screen of travel — the memos hit, and
  // when it does change, the padding means what comes into view was already drawn. The
  // cost of the padding is that roughly twice the viewport is kept live in each axis;
  // that is still an order of magnitude less than everything.
  const cullRect = useMemo(() => {
    const s = transform.scale;
    if (!(s > 0) || viewport.w === 0) return null;
    const cell = Math.max(1, viewport.w / s / 4);
    const lo = (v: number) => Math.floor(v / cell) * cell - cell;
    const hi = (v: number) => Math.ceil(v / cell) * cell + cell;
    return {
      x0: lo(-transform.x / s),
      y0: lo(-transform.y / s),
      x1: hi((viewport.w - transform.x) / s),
      y1: hi((viewport.h - transform.y) / s),
    };
  }, [transform, viewport]);

  // The same boxes again, moved into the pan-free space the group labels are laid out in
  // and snapped to a coarse grid.
  //
  // A group name must not print on top of its graph's name, which is why MapLabels seeds
  // its collision list with this. But it is a SEED — it decides ties, not content — and
  // feeding it an exact pixel position would undo the memo it is passed to: at overview
  // altitude a graph name is pan-free (it floats above its blob), but once the reader is
  // inside a graph the name pins itself to the viewport, so its pan-free position slides
  // by exactly as much as the drag. Rounding to a grid coarser than the jitter means the
  // seed holds still through a drag, and the region names below it are laid out once
  // instead of once a frame. The cost of the rounding is nothing: a label that was going
  // to clear the title by 8px may now clear it by 12.
  const titleSeeds = useMemo(() => {
    const SNAP = 16;
    const snap = (v: number) => Math.round(v / SNAP) * SNAP;
    const out = new Map<string, Box>();
    for (const [id, t] of titles) {
      const w = labelWidth(t.text, t.fontSize) / 2;
      const h = t.fontSize * 0.7;
      out.set(id, {
        x0: snap(t.x - transform.x - w), y0: snap(t.y - transform.y - h),
        x1: snap(t.x - transform.x + w), y1: snap(t.y - transform.y + h),
      });
    }
    return out;
  }, [titles, transform.x, transform.y]);

  // Fetch the interior of anything the reader has flown close enough to see inside of.
  // Gated on being on screen (frames is already culled), past the prefetch threshold,
  // and not dimmed by search — a graph the reader has filtered out shouldn't decrypt.
  useEffect(() => {
    for (const f of frames) {
      if (f.dimmed || f.detail || f.emojiPx < DETAIL_FROM_PX) continue;
      requestDetail(f.entry, () => setDetailTick((n) => n + 1));
    }
  }, [frames]);

  // Whatever the reader is currently pointing at, resolved to the DEEPEST thing that is
  // actually drawn there: a node if nodes are showing and one is under the cursor, else
  // a group if groups are showing, else the graph. Each level is only considered once the
  // camera has actually revealed it, so a click at overview altitude still selects the
  // whole graph even though the node geometry exists in memory.
  const hitTest = useCallback((clientX: number, clientY: number): MapSelection | null => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const t = transformRef.current;
    const worldX = (clientX - rect.left - t.x) / t.scale;
    const worldY = (clientY - rect.top - t.y) / t.scale;

    // Against the shape, not the square around it. A blob's bounding box is a great deal
    // larger than the blob — most of the clear ground between two graphs falls inside
    // one — so testing the box put an invisible halo around every graph that both picked
    // it up from empty ground and swallowed the click-outside that ascends the hierarchy.
    // Nearest centre still breaks a tie, for the overlap two big neighbours can have.
    let hit: Frame | null = null;
    let best = Infinity;
    for (const f of framesRef.current) {
      if (f.dimmed) continue;
      if (!pointInBlob(f, worldX, worldY)) continue;
      const d = Math.hypot(f.x - worldX, f.y - worldY);
      if (d < best) { best = d; hit = f; }
    }
    if (!hit) return null;
    const { detail, fit, dcx, dcy } = hit;
    if (!detail || fit === 0) return { entryId: hit.entry.id, nodeId: null };

    // Into the graph's own layout units, where the detail geometry lives.
    const lx = (worldX - hit.x) / fit + dcx;
    const ly = (worldY - hit.y) / fit + dcy;

    if (hit.nodeAlpha > 0.001) {
      // A generous radius: the disc is the target, but a near miss reads as a miss-click
      // rather than as a deliberate pick of the region behind it.
      const reach = detail.nodeRadius * 1.6;
      let nodeHit: string | null = null;
      let nodeBest = Infinity;
      for (const n of detail.nodes) {
        const d = Math.hypot(n.x - lx, n.y - ly);
        if (d < reach && d < nodeBest) { nodeBest = d; nodeHit = n.id; }
      }
      if (nodeHit) return { entryId: hit.entry.id, nodeId: nodeHit };
    }

    if (hit.groupAlpha > 0.001) {
      // Smallest containing group wins — a nested region is the more specific answer.
      let groupHit: string | null = null;
      let groupBest = Infinity;
      for (const g of detail.groups) {
        if (g.size >= groupBest) continue;
        if (!pointInPath(g.path, lx, ly)) continue;
        groupBest = g.size;
        groupHit = g.id;
      }
      if (groupHit) return { entryId: hit.entry.id, nodeId: groupHit };
    }

    return { entryId: hit.entry.id, nodeId: null };
  }, [transformRef]);

  /** The middle of the map the reader can actually SEE — past the panel, above the sheet.
   *  What the zoom controls hold fixed. Anchoring them on the middle of the window
   *  instead put the fixed point behind the open panel, so pressing + walked whatever was
   *  being read sideways out of view. */
  const visibleCentre = useCallback(() => {
    const el = containerRef.current;
    const rect = el?.getBoundingClientRect();
    const w = rect?.width ?? viewportRef.current.w;
    const h = rect?.height ?? viewportRef.current.h;
    const { l, b } = insetRef.current;
    return { x: l + (w - l) / 2, y: (h - b) / 2 };
  }, []);

  const zoomIn = useCallback(() => {
    const c = visibleCentre();
    zoomAbout(1.4, c.x, c.y, true);
  }, [visibleCentre, zoomAbout]);

  const zoomOut = useCallback(() => {
    const c = visibleCentre();
    zoomAbout(0.7, c.x, c.y, true);
  }, [visibleCentre, zoomAbout]);

  // Everything focusEntity has to consult, mirrored so the callback can stay stable. See
  // the note at the end of it for why that matters.
  const focusRef = useRef({ placed, viewport, isMobile, selection, split });
  useEffect(() => { focusRef.current = { placed, viewport, isMobile, selection, split }; });

  // The camera half of "focus this entity" — no selection, no panel state, just where the
  // transform ends up. Split out so "tether" (see the details panel's own toggle) can
  // move the map off a text-pane scroll without also re-selecting the node: the normal
  // path's setSelection is what scrolls the column TO a node in the first place, and
  // running that off the column's own scroll would fight the reader's finger.
  const frameEntity = useCallback((entryId: string, nodeId: string | null, tethered = false) => {
    const f = focusRef.current.placed.find((p) => p.entry.id === entryId);
    if (!f) return;

    const detail = getDetail(entryId);
    if (!detail) {
      requestDetail(f.entry, () => setDetailTick((n) => n + 1));
      if (nodeId !== null) {
        setPendingFocus({ entryId, nodeId });
        return;
      }
    }

    // Where the panel WILL be once this selection has opened it, which is not where it is
    // right now if it is closed or put away: a camera that centres against a panel that
    // is about to appear lands its target off to one side for the length of the slide.
    const { viewport: vp, isMobile: stacked, selection: cur, split: curSplit } = focusRef.current;
    const opening = cur === null || curSplit === "map";
    const predictedInsetL = stacked ? 0 : panelWidth(vp.w);
    const predictedInsetB = stacked ? mobilePeekPx(vp.h) : 0;
    const curInsetL = opening ? predictedInsetL : insetRef.current.l;
    const curInsetB = opening ? predictedInsetB : insetRef.current.b;

    const visW = Math.max(1, vp.w - curInsetL);
    const visH = Math.max(1, vp.h - curInsetB);
    if (visW < MAP_MIN_PX) return;

    const centreOn = (wx: number, wy: number, scale: number) => flyTo({
      scale,
      x: curInsetL + visW / 2 - wx * scale,
      y: visH / 2 - wy * scale,
    });

    if (nodeId !== null && detail) {
      const { fit, span, dcx, dcy } = fitOf(f.size, detail);
      if (fit > 0) {
        const node = detail.nodes.find((n) => n.id === nodeId);
        if (node) {
          // Node selection: prominently frame the node without fitting incident edges
          const scale = clamp(Math.max(transformRef.current.scale, scaleForEmojiPx(28, f.size, span)), MIN_SCALE, MAX_SCALE);
          centreOn(f.x + (node.x - dcx) * fit, f.y + (node.y - dcy) * fit, scale);
          return;
        }

        const group = detail.groups.find((g) => g.id === nodeId);
        if (group) {
          // Group selection: fill the visible map pane with the group
          const gw = Math.max(1, (group.bounds.x1 - group.bounds.x0) * fit);
          const gh = Math.max(1, (group.bounds.y1 - group.bounds.y0) * fit);
          const scale = clamp(Math.min(visW / gw, visH / gh) * 0.85, MIN_SCALE, MAX_SCALE);
          centreOn(f.x + (group.cx - dcx) * fit, f.y + (group.cy - dcy) * fit, scale);
          return;
        }
      }

      // Named something the terrain has no answer for. The column carries a section for
      // every group heading, but the map draws only TOP-LEVEL groups (computeDetail skips
      // `box.nesting !== 0`, and any group whose outline failed to trace) — so a nested
      // group's divider is a real section of prose with nothing on the map to aim at.
      //
      // A deliberate pick — a tap, a search hit, a tour stop — still falls through to the
      // whole-graph frame below, which is at least an answer to a question someone asked.
      // A FOLLOW must not: it fires off the scroll, several times a screenful, and hauling
      // the camera out to the whole graph and back in at the next section that does
      // resolve is exactly the zoom-out-between-nodes the reader sees. Hold instead — the
      // map is already showing the part of the graph they were reading a moment ago, which
      // is the truest thing it can say about a heading it cannot draw.
      if (tethered) return;
    }

    // Graph selection (nodeId === null) or fallback: fill the map pane with the graph
    const scale = clamp(Math.min(visW, visH) * 0.85 / f.size, MIN_SCALE, MAX_SCALE);
    centreOn(f.x, f.y, scale);
    // Every input this reads comes out of a ref, so the callback itself never changes
    // identity. A camera that animates writes the transform every frame, and a
    // callback that changed with it would rebuild everything that depends on it (the
    // tour transport among them) sixty times a second.
  }, [flyTo, transformRef]);

  // Fill the map pane with the chosen entity, AND make it the selection: the column
  // scrolls to it (MapDetails reads `nodeId` off the selection) and the panel opens if it
  // wasn't already. Everything that answers a tap — a pin, a search result, a related-node
  // link — wants both; only "tether" wants the camera move alone.
  const focusEntity = useCallback((entryId: string, nodeId: string | null) => {
    // Read before setSelection below overwrites it: this is what the panel looked like a
    // moment ago, which is exactly "was anything open" — see openColumn's own note on why
    // that distinction matters on a phone.
    const wasClosed = focusRef.current.selection === null;
    setSelection({ entryId, nodeId });
    openColumn(wasClosed);
    frameEntity(entryId, nodeId);
  }, [openColumn, frameEntity]);

  /** "Go to this node of whatever graph the panel is showing" — stable, because it reads
   *  the selection out of the same ref focusEntity does.
   *
   *  It has to be. The details panel hands this straight down to the markdown renderer as
   *  part of the component map that turns [label](node:id) into a working link, and
   *  react-markdown re-parses a document whenever that map changes identity. Written
   *  inline, it changed on every render — and this component re-renders on every frame of
   *  every camera move, so panning the map re-parsed the prose of every node on screen,
   *  sixty times a second. */
  const selectNodeHere = useCallback((nodeId: string | null) => {
    const entryId = focusRef.current.selection?.entryId;
    if (entryId) focusEntity(entryId, nodeId);
  }, [focusEntity]);

  /** The "tether" toggle's own version of the above: as the column scrolls, the section
   *  the reader has arrived at becomes the selection AND the camera frames it — the same
   *  pair of things a tap on the map does, driven from the other end. Making it the
   *  selection is what lights the node up on the terrain, marks its section in the
   *  column, and moves the transport's own position readout onto it; a camera move alone
   *  would leave all three pointing at wherever the reader last tapped.
   *
   *  What it must NOT do is scroll the column, which is the one thing `setSelection`
   *  normally causes (see MapDetails' scroll effect) — the column's own scroll is what
   *  got us here, and scrolling it back would fight the reader's finger. MapDetails
   *  recognises the selection coming back as an echo of what it just emitted and skips
   *  that scroll; see `tetherEmittedRef` there.
   *
   *  Null (the reader scrolled back up to the card, past any node or group) selects the
   *  graph itself and fills the pane with it, same as picking the graph on the map. */
  const tetherNodeHere = useCallback((nodeId: string | null) => {
    const entryId = focusRef.current.selection?.entryId;
    if (!entryId) return;
    // Never a fresh object for an unchanged position: this fires off scroll, and a new
    // selection identity per scroll callback would rebuild the whole prose column.
    setSelection((cur) => (cur && cur.entryId === entryId && cur.nodeId === nodeId ? cur : { entryId, nodeId }));
    frameEntity(entryId, nodeId, true);
  }, [frameEntity]);

  const handleMapClick = useCallback((clientX: number, clientY: number) => {
    const hit = hitTest(clientX, clientY);

    if (selection === null) {
      if (hit) {
        focusEntity(hit.entryId, hit.nodeId);
      }
      return;
    }

    // An entity is currently selected
    const curDetail = getDetail(selection.entryId);
    const memberOf = curDetail?.graph ? buildMemberOf(curDetail.graph) : null;

    if (selection.nodeId !== null) {
      const isSelectedNode = Boolean(curDetail?.nodes.some((n) => n.id === selection.nodeId));
      const isSelectedGroup = Boolean(curDetail?.groups.some((g) => g.id === selection.nodeId));

      const hitDetail = hit ? getDetail(hit.entryId) : null;
      const clickedNode = Boolean(hit && hit.nodeId && hitDetail?.nodes.some((n) => n.id === hit.nodeId));

      // Direct click on another node
      if (clickedNode && hit) {
        focusEntity(hit.entryId, hit.nodeId);
        return;
      }

      // Direct click on the same selected entity
      if (hit && hit.entryId === selection.entryId && hit.nodeId === selection.nodeId) {
        focusEntity(selection.entryId, selection.nodeId);
        return;
      }

      // User clicked outside the entity: select its container
      if (isSelectedNode) {
        const parentGroupId = curDetail?.graph.nodes[selection.nodeId]?.group ?? memberOf?.get(selection.nodeId);
        if (parentGroupId) {
          focusEntity(selection.entryId, parentGroupId);
        } else {
          focusEntity(selection.entryId, null);
        }
        return;
      }

      if (isSelectedGroup) {
        const parentGroupId = memberOf?.get(selection.nodeId);
        if (parentGroupId) {
          focusEntity(selection.entryId, parentGroupId);
        } else {
          focusEntity(selection.entryId, null);
        }
        return;
      }
    }

    // A graph was selected (selection.nodeId === null)
    if (hit && hit.entryId === selection.entryId) {
      if (hit.nodeId !== null) {
        // Clicked a node or group inside this graph
        focusEntity(hit.entryId, hit.nodeId);
        return;
      }
      // Clicked graph background: refit graph
      focusEntity(hit.entryId, null);
      return;
    }

    if (hit && hit.entryId !== selection.entryId) {
      // Clicked another graph
      focusEntity(hit.entryId, hit.nodeId);
      return;
    }

    // User clicked outside the graph onto empty canvas:
    // "if the selected entity is a graph, and the user clicks outside, just zoom out a little."
    // Ends any running tour too: with the card gone there is no transport left to control
    // it by (the divider is what carries it now, and it only shows with a selection).
    setSelection(null);
    stopTourRef.current();
    zoomOut();
  }, [selection, hitTest, focusEntity, zoomOut]);

  const applyHover = useCallback((x: number, y: number) => {
    const hit = hitTest(x, y);
    setHoveredId((prev) => (prev === (hit?.entryId ?? null) ? prev : hit?.entryId ?? null));
    setHoveredNodeId((prev) => (prev === (hit?.nodeId ?? null) ? prev : hit?.nodeId ?? null));
  }, [hitTest]);

  // The map moving is as good as the pointer moving: what is under the cursor changes
  // either way, and a wheel zoom is the common case of the first with none of the second.
  useEffect(() => {
    const p = pointerRef.current;
    if (p) applyHover(p.x, p.y);
  }, [applyHover, transform, detailTick]);

  // The gestures themselves live in useMapCamera; these are the three things it hands
  // back to the view, wired through the refs the hook reads so its own handlers never
  // change identity.
  useEffect(() => {
    onTapRef.current = handleMapClick;
    onGrabRef.current = () => {
      setRefitting(false);
    };
    onHoverRef.current = (x, y) => {
      pointerRef.current = { x, y };
      applyHover(x, y);
    };
  });

  // Fly to something that couldn't be flown to when it was asked for. A graph created a
  // moment ago has no place in the pack until the next render; a node picked out of the
  // search list belongs to a graph whose interior may not be loaded at all. Both resolve
  // here, on whichever later render finally has what they need — the effect simply
  // returns until then.
  useEffect(() => {
    if (!pendingFocus) return;
    const target = placed.find((p) => p.entry.id === pendingFocus.entryId);
    if (!target) return;

    if (pendingFocus.nodeId !== null) {
      if (!getDetail(pendingFocus.entryId)) {
        requestDetail(target.entry, () => setDetailTick((n) => n + 1));
        return;
      }
       
      focusEntity(pendingFocus.entryId, pendingFocus.nodeId);
      setPendingFocus(null);
      return;
    }

    focusEntity(pendingFocus.entryId, null);
    setPendingFocus(null);
  }, [pendingFocus, placed, detailTick, focusEntity]);

  // Moving to a stop is one action, not an effect: it sets where we are in the tour and
  // flies the camera there, and everything else — the column scrolling, the marker on the
  // map — falls out of the selection focusEntity sets. Only the WAITING between stops needs
  // a timer.
  const goToStop = useCallback((index: number) => {
    const t = tourRef.current;
    if (!t || index < 0 || index >= t.stops.length) return;
    setTour({ ...t, index });
    focusEntity(t.entryId, t.stops[index]);
  }, [focusEntity]);

  const stopTour = useCallback(() => { setTour(null); }, []);
  // showWholeMap is declared before this and has to be able to end a tour; a ref keeps
  // the two from having to be ordered around each other.
  const stopTourRef = useRef(stopTour);
  useEffect(() => { stopTourRef.current = stopTour; });

  const fitToScreen = useCallback(() => {
    const targetEntryId = selection?.entryId || recentId || (entries.length > 0 ? entries[0].id : null);
    if (targetEntryId) {
      focusEntity(targetEntryId, selection?.nodeId ?? null);
    }
  }, [selection, recentId, entries, focusEntity]);

  /** Back up to the whole library — the view the map opened on, and until now the one
   *  view it could never be asked for again. Clears the selection on the way: "show me
   *  everything" and "keep this one graph's card open" are different requests, and the
   *  panel would otherwise cover a third of what was just asked for.
   *
   *  "All" has to mean all, so this also asks for the graphs the map has not reached for
   *  yet — the outer tiers only load on the way out, and a fit computed over the two
   *  priority graphs is a fit over the wrong library. The refit that follows each arrival
   *  is what `refitting` is for. */
  const showWholeMap = useCallback(() => {
    setSelection(null);
    stopTourRef.current();
    setRefitting(true);
    if (!tier2LoadedRef.current) {
      tier1LoadedRef.current = true;
      tier2LoadedRef.current = true;
      void loadRemainingMapEntries((entry) => {
        loadedIdsRef.current.add(entry.id);
        setEntries((prev) => [...prev.filter((e) => e.id !== entry.id), entry]);
      }, loadedIdsRef.current, "all");
    }
    const fit = wholeMapTransform();
    if (fit) flyTo(fit);
  }, [wholeMapTransform, flyTo]);

  // Hold the whole-library framing while the outer tiers arrive, then let go. Any grab of
  // the map ends it: the reader has taken over, and a refit under their hand would be the
  // camera arguing with them.
  useEffect(() => {
    if (!refitting) return;
    const fit = wholeMapTransform();
    if (fit) flyTo(fit);
    // Long enough for a slow tier to land, short enough that it cannot surprise anyone
    // who has wandered off and come back.
    const handle = window.setTimeout(() => setRefitting(false), 4000);
    return () => window.clearTimeout(handle);
  }, [refitting, placed, wholeMapTransform, flyTo]);

  // A search result is a destination, so picking one flies there and opens its card —
  // the graph framed whole, a node centred at reading altitude. Both go through
  // pendingFocus rather than moving the camera here: a node's graph may not have loaded
  // its interior yet, and there is nothing to aim at until it has.
  const pickResult = useCallback((hit: SearchHit) => {
    // The same "was anything open a moment ago" focusEntity asks, rather than an
    // unconditional yes. A search that jumps to a node of the graph already being read is
    // not a fresh open, and treating it as one dropped a phone's sheet from full height
    // back to the peek — collapsing the reader's own reading surface to answer a search
    // within the thing they were already reading.
    openColumn(focusRef.current.selection === null);
    setSelection({ entryId: hit.entryId, nodeId: hit.nodeId });
    setPendingFocus({ entryId: hit.entryId, nodeId: hit.nodeId });
  }, [openColumn]);

  // A pull request, from the search box or the drawer: the local server fetches and
  // analyses it, the graph is saved on this device like any other, and the map goes to it.
  const [prStatus, setPrStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const openPr = useCallback(async (ref: { repo: string; number: number }) => {
    const label = `${ref.repo}#${ref.number}`;
    setPrStatus({ text: `Analysing ${label}…` });
    try {
      const g = await api<{ id: string; title: string; yaml: string }>("/api/prs/graph", {
        method: "POST",
        body: { repo: ref.repo, number: ref.number },
      });
      saveLocalGraph(g.id, g.title, g.yaml);
      const entry = localMapEntry(g.id);
      if (!entry) throw new Error("the graph could not be read back");
      // Reopened after new commits: the old geometry and node index are stale.
      if (entries.some((e) => e.id === g.id)) clearDetail();
      setEntries((prev) => [...prev.filter((e) => e.id !== g.id), entry]);
      setQuery("");
      setMenuOpen(false);
      setPrStatus(null);
      pickResult({ kind: "graph", entryId: g.id, nodeId: null, title: g.title, source: entry.source });
    } catch (e) {
      const text = e instanceof StorageQuotaError
        ? "This browser is out of room for graphs."
        : e instanceof ApiError && e.code === "logged-out"
          ? "gh is not logged in: run `gh auth login`, then try again."
          : `${label}: ${e instanceof Error ? e.message : String(e)}`;
      setPrStatus({ text, error: true });
    }
  }, [pickResult, entries]);

  const onSearchPick = useCallback((hit: SearchHit) => {
    if (hit.kind === "pr") void openPr(hit as PrHit);
    else pickResult(hit);
  }, [openPr, pickResult]);

  // Picking a tour from the selector frames its first stop.
  const startTour = useCallback((entryId: string, tourId: string, title: string) => {
    const detail = getDetail(entryId);
    if (!detail) return;
    const stops = tourStops(detail.graph, tourId, { testsLast });
    if (stops.length === 0) return;
    setTour({ entryId, tourId, title, stops, index: 0 });
    focusEntity(entryId, stops[0]);
  }, [focusEntity, testsLast]);

  // Moving the tests moves the stops of a tour already under way with them, so the
  // transport keeps walking the column the reader sees. Where the reader is stays put:
  // the transport reads its position off the selection.
  const toggleTestsLast = useCallback(() => {
    const next = !testsLast;
    setTestsLast(next);
    try { localStorage.setItem(TESTS_LAST_KEY, String(next)); } catch { /* not saved, still applied */ }
    setTour((t) => {
      const detail = t?.tourId ? getDetail(t.entryId) : null;
      if (!t || !t.tourId || !detail) return t;
      const stops = tourStops(detail.graph, t.tourId, { testsLast: next });
      return { ...t, stops, index: Math.max(0, stops.indexOf(t.stops[t.index])) };
    });
  }, [testsLast]);

  // A selected graph loads its interior whatever the altitude: the panel's card is built
  // from the graph's own meta, which only arrives with the detail.
  useEffect(() => {
    if (!selection) return;
    const entry = entries.find((e) => e.id === selection.entryId);
    if (entry) requestDetail(entry, () => setDetailTick((n) => n + 1));
  }, [selection, entries]);

  const selectedEntry = selection ? entries.find((e) => e.id === selection.entryId) ?? null : null;

  // Power-of-two grid stepping: the world pitch doubles or halves so the drawn pitch
  // stays near GRID_TARGET_PX at any zoom.
  const gridPx = useMemo(() => {
    const ideal = GRID_TARGET_PX / (GRID_BASE * transform.scale);
    const k = Math.pow(2, Math.round(Math.log2(ideal > 0 ? ideal : 1)));
    const px = GRID_BASE * k * transform.scale;
    return Number.isFinite(px) && px > 1 ? px : GRID_TARGET_PX;
  }, [transform.scale]);
  const activeTransport = useMemo(() => {
    void detailTick;
    if (!selection) return null;
    const detail = getDetail(selection.entryId);
    // The graph's default tour is a cover-to-cover authored one if it has one, and the
    // full walkthrough otherwise — never just whatever tours[0] is.
    const defaultId = detail ? defaultTourId(detail.graph) : "topological";
    const defaultTitle = detail ? tourTitle(detail.graph, defaultId) : "Full walkthrough";
    const resolvedStops = detail ? tourStops(detail.graph, defaultId, { testsLast }) : [];

    const currentTour = (tour && tour.entryId === selection.entryId) ? tour : null;
    const stops = currentTour ? currentTour.stops : resolvedStops;
    // Which stop the transport says the reader is on. Derived from the SELECTION wherever
    // the selection names one of the stops, not from the loaded tour's own cursor: the
    // selection is what every other way of moving through a graph writes to — a tap on
    // the terrain, a search hit, a link in the prose, and now scrolling the column with
    // the tether on — and a readout that only ever moved when the transport's own buttons
    // were pressed would sit on stop 3 while the reader was plainly reading stop 9. The
    // step buttons below read this same number, so stepping goes on from where the reader
    // actually is rather than from wherever the tour was abandoned.
    const selectedIdx = selection.nodeId ? stops.indexOf(selection.nodeId) : -1;
    const index = selectedIdx >= 0 ? selectedIdx
      : currentTour ? currentTour.index
      : 0;
    const total = stops.length;

    return {
      title: currentTour?.title ?? defaultTitle,
      index,
      total,
      onFirst: () => {
        if (currentTour) goToStop(0);
        else if (stops.length > 0) {
          setTour({ entryId: selection.entryId, tourId: defaultId, title: defaultTitle, stops, index: 0 });
          focusEntity(selection.entryId, stops[0]);
        }
      },
      onPrev: () => {
        const prevIdx = index - 1;
        if (prevIdx >= 0 && prevIdx < stops.length) {
          if (currentTour) goToStop(prevIdx);
          else {
            setTour({ entryId: selection.entryId, tourId: defaultId, title: defaultTitle, stops, index: prevIdx });
            focusEntity(selection.entryId, stops[prevIdx]);
          }
        }
      },
      onNext: () => {
        const nextIdx = index + 1;
        if (nextIdx < stops.length) {
          if (currentTour) goToStop(nextIdx);
          else {
            setTour({ entryId: selection.entryId, tourId: defaultId, title: defaultTitle, stops, index: nextIdx });
            focusEntity(selection.entryId, stops[nextIdx]);
          }
        }
      },
      onLast: () => {
        const lastIdx = stops.length - 1;
        if (lastIdx >= 0) {
          if (currentTour) goToStop(lastIdx);
          else {
            setTour({ entryId: selection.entryId, tourId: defaultId, title: defaultTitle, stops, index: lastIdx });
            focusEntity(selection.entryId, stops[lastIdx]);
          }
        }
      },
    };
  }, [selection, tour, detailTick, goToStop, focusEntity, testsLast]);

  // ---------------------------------------------------------------------------
  // The route, both ways.
  //
  // The map is the app's home, and until now nothing about where you were standing on it
  // was addressable: Back didn't undo a fly-to, a reload dumped you at the opening fit,
  // and there was no way to send anyone "look at this region".
  // ---------------------------------------------------------------------------
  const selKey = selection ? `${selection.entryId}::${selection.nodeId ?? ""}` : "";
  const reportedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!onSelectionChange) return;
    const prev = reportedRef.current;
    if (prev === selKey) return;
    reportedRef.current = selKey;
    // A new graph is somewhere the reader chose to go, and gets its own history entry so
    // Back walks the reading path. Moving between the nodes of a graph already open —
    // every stop of a tour, every link followed in the column — replaces instead: a tour
    // of forty stops should not cost forty presses of Back to leave.
    const push = selection !== null && (prev === null || prev.split("::")[0] !== selection.entryId);
    onSelectionChange(selection, push);
  }, [selKey, selection, onSelectionChange]);

  // The other direction: a URL arrived at (a fresh load, or Back) says where to point.
  const appliedRouteRef = useRef<string | null>(null);
  useEffect(() => {
    const key = initialSelection ? `${initialSelection.entryId}::${initialSelection.nodeId ?? ""}` : "";
    if (!key || appliedRouteRef.current === key || key === selKey) {
      if (key) appliedRouteRef.current = key;
      return;
    }
    if (!entries.some((e) => e.id === initialSelection!.entryId)) {
      // The graph named in the URL may live in a tier the map hasn't reached for yet —
      // a shared graph, a curated one. Ask for the rest of the library and try again on
      // the render that brings it in.
      if (loaded && !tier2LoadedRef.current) {
        tier1LoadedRef.current = true;
        tier2LoadedRef.current = true;
        void loadRemainingMapEntries((entry) => {
          loadedIdsRef.current.add(entry.id);
          setEntries((prev) => [...prev.filter((e) => e.id !== entry.id), entry]);
        }, loadedIdsRef.current, "all");
      }
      return;
    }
    appliedRouteRef.current = key;
    // Suppress the report-back only when the URL already encodes this exact selection —
    // a genuine #g/<entry> deep link, arriving here is not a move to report back. A
    // share link (?share=<id>#<key>) does NOT start out in that form: its hash is an
    // encryption key, not an entry id, and it still needs this one-time rewrite to the
    // canonical #g/<entry> address — otherwise the report below never fires, and a
    // stray onSelectionChange(null, …) from mount (see effect above) is left as the last
    // word, stripping the key from the address bar with nothing valid put in its place.
    const canonicalHash = `#g/${encodeURIComponent(initialSelection!.entryId)}`;
    if (window.location.hash.startsWith(canonicalHash)) reportedRef.current = key;

    setSelection(initialSelection);
    setPendingFocus(initialSelection);
  }, [initialSelection, selKey, entries, loaded]);

  // ---------------------------------------------------------------------------
  // Search that moves the camera when it has to.
  //
  // Dimming alone answers "which of these" but not "where is it": a query whose matches
  // are all off screen left a map gone dark with nothing lit on it. So when nothing lit
  // is currently in view, fly to the lit set — and ONLY then, because moving the camera
  // for a match already on screen would throw away the context the reader is searching in.
  // ---------------------------------------------------------------------------
  const litKey = litIds === null ? "" : [...litIds].sort().join(",");
  useEffect(() => {
    if (litIds === null || litIds.size === 0) return;
    if (frames.some((f) => !f.dimmed)) return;
    const targets = placed.filter((p) => litIds.has(p.entry.id));
    if (targets.length === 0) return;
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const { l, b } = insetRef.current;
    const visW = Math.max(1, rect.width - l);
    const visH = Math.max(1, rect.height - b);
    const x0 = Math.min(...targets.map((p) => p.x - p.size / 2));
    const x1 = Math.max(...targets.map((p) => p.x + p.size / 2));
    const y0 = Math.min(...targets.map((p) => p.y - p.size / 2));
    const y1 = Math.max(...targets.map((p) => p.y + p.size / 2));
    const scale = clamp(
      Math.min(visW / Math.max(1, x1 - x0), visH / Math.max(1, y1 - y0)) * 0.8,
      MIN_SCALE,
      MAX_SCALE,
    );
    flyTo({
      scale,
      x: l + visW / 2 - ((x0 + x1) / 2) * scale,
      y: visH / 2 - ((y0 + y1) / 2) * scale,
    });
    // Keyed on WHICH graphs are lit, not on the query: refining "pho" to "phot" with the
    // same one graph matching is not a new destination.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- litKey stands in for litIds; frames must not retrigger this
  }, [litKey]);

  // The details panel, held as a memoised element for the same reason the prose inside it
  // is (see NodeContent): this component re-renders on every frame of every camera move,
  // and the panel is the map's whole reading surface — a section per node on screen, each
  // with its own heading, link rows and prose. None of it depends on where the camera is
  // pointed. Holding the element means a pan reconciles the canvas and nothing else.
  //
  // The dependency list is the contract, and it is checked: react-hooks/exhaustive-deps
  // fails the build if this memo is ever left holding a stale panel.
  const detailsPanel = useMemo(() => {
    void detailTick; // getDetail reads state that lives outside React; this re-reads it
    if (!selection || !selectedEntry) return null;
    const curDetail = getDetail(selection.entryId);

    return (
      <MapDetails
        entry={selectedEntry}
        detail={curDetail}
        nodeId={selection.nodeId}
        onSelectNode={selectNodeHere}
        // The seam's document toggle is the close control where the panes sit side by
        // side, so the title bar carries no second one. On a narrow screen the sheet
        // keeps its own: dismissing the card outright and shrinking it to nothing are
        // different intentions there, and the toggle only does the second.
        onClose={dividerOn && !isMobile ? undefined : () => { setSelection(null); stopTour(); }}
        onStartTour={(tourId, title) => startTour(selection.entryId, tourId, title)}
        // No stepper dock on a phone: the sheet is already the thumb's whole surface, and
        // scrolling the column is how a reader moves through it there.
        transport={isMobile ? undefined : activeTransport}
        activeTourId={tour?.entryId === selectedEntry.id ? (tour.tourId ?? tour.title) : undefined}
        // Mobile only: the sheet's own two states with content on screen, and the steps
        // between them now that there's no seam left to drag it there. The grip walks
        // the pair in both directions — full is a step down to peek, not a way out.
        sheetState={isMobile && dividerOn ? (split === "text" ? "full" : split === "split" ? "peek" : undefined) : undefined}
        onExpandSheet={() => setSplit("text")}
        onCollapseSheet={() => setSplit("split")}
        // Both platforms, whenever the map and the column are actually on screen
        // together — a phone's peek height counts same as the desktop split, and full
        // height (map gone) or collapsed (column gone) don't, since there is nothing
        // left for a tether to move relative to the other.
        tetherAvailable={dividerOn && split === "split"}
        onTetherNode={tetherNodeHere}
        testsLast={testsLast}
        onToggleTestsLast={toggleTestsLast}
      />
    );

  }, [selection, selectedEntry, detailTick, dividerOn, isMobile, tour, activeTransport,
      selectNodeHere, startTour, stopTour, split, tetherNodeHere, testsLast, toggleTestsLast]);

  const gridTransform = `translate(${transform.x} ${transform.y}) rotate(${GRID_ANGLE})`;

  return (
    <div
      className="map-view"
      data-split={dividerOn ? split : undefined}
      // The panel's size and where the visible map starts, in one place, for everything
      // that has to agree about them: the panel, and the header that lines up above it.
      style={panelOpen ? ({
        "--map-panel-w": `${panelPx}px`,
        "--map-panel-h": `${sheetPx}px`,
        "--map-inset-l": `${insetLeft}px`,
        "--map-inset-b": `${insetBottom}px`,
      } as React.CSSProperties) : undefined}
    >
      {/* Fixed at the top-left corner whatever the panel is doing — see .map-header. Not
          on a phone with the sheet at full height: the header sits above the sheet's own
          stacking regardless of how tall the sheet is, so it has to actually stop
          rendering rather than merely be covered — a floating search box over what is
          meant to read as the graph's own full-screen page. */}
      {!mobileFull && (
        <header className="map-header">
          <div className="map-search-container">
            <MapSearch
              query={query}
              onQuery={setQuery}
              sections={sections}
              indexing={indexing}
              onPick={onSearchPick}
              onEngage={() => setSearchEngaged(true)}
              placeholder={isMobile ? "Search…" : hasApi() ? "Search, or paste a pull request URL" : "Search graphs and nodes"}
              onMenu={() => { setSearchEngaged(true); setMenuOpen(true); }}
            />
            {prStatus && (
              <div className={`map-pr-status ambient amb-elevation-1 elevation-1${prStatus.error ? " map-pr-status--error" : ""}`} role="status">
                <span>{prStatus.text}</span>
                {prStatus.error && (
                  <button type="button" className="map-pr-status-close" onClick={() => setPrStatus(null)} aria-label="Dismiss">×</button>
                )}
              </div>
            )}
            {/* Desktop's one collapse control now — there is no seam beside the panel any
                more to carry it. Put away here means "map" (selection kept, panel off
                screen); picking anything brings it back (see openColumn). */}
            {!isMobile && dividerOn && split !== "map" && (
              <button
                type="button"
                className="map-collapse-btn"
                onClick={() => setSplit("map")}
                title="Collapse the reading panel"
                aria-label="Collapse the reading panel"
              >
                <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M4 4 L16 16 M16 4 L4 16" />
                </svg>
              </button>
            )}
          </div>
        </header>
      )}
      <MapMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        onOpenPr={hasApi() ? (ref) => void openPr(ref) : undefined}
        entries={entries}
        activeEntryId={selection?.entryId ?? null}
        onPick={(entryId) => {
          setMenuOpen(false);
          stopTour();
          pickResult({ kind: "graph", entryId, nodeId: null, title: "", source: "device" });
        }}
      />
      {detailsPanel}
      {/* The corner the map keeps for its own controls, and nothing else. Creating a graph
          used to sit here too on a phone, as a round button directly above the stack —
          which put a plus for "new graph" an inch above a plus for "zoom in", both white
          on a circle, and left which was which to be inferred from the order they happened
          to be stacked in. It is inside the search box now (see MapSearch's onNew). None
          of this means anything once the map itself has stopped rendering underneath. */}
      {!mobileFull && (
      <div className={`map-bottom-right${panelOpen && isMobile ? " map-bottom-right--above-panel" : ""}`}>
      <div className="map-floating-controls ambient amb-elevation-3 elevation-3" role="toolbar" aria-label="Map zoom and navigation controls">
        <button className="map-control-btn" onClick={zoomIn} title="Zoom in" aria-label="Zoom in">
          <svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <line x1="10" y1="4" x2="10" y2="16" />
            <line x1="4" y1="10" x2="16" y2="10" />
          </svg>
        </button>
        <div className="map-control-divider" />
        <button className="map-control-btn" onClick={zoomOut} title="Zoom out" aria-label="Zoom out">
          <svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <line x1="4" y1="10" x2="16" y2="10" />
          </svg>
        </button>
        <div className="map-control-divider" />
        <button className="map-control-btn" onClick={fitToScreen} title="Fit to screen" aria-label="Fit to screen">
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
        <button className="map-control-btn" onClick={showWholeMap} title="Show all graphs" aria-label="Show all graphs">
          <svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="10" cy="10" r="7" />
            <ellipse cx="10" cy="10" rx="3" ry="7" />
            <line x1="3" y1="10" x2="17" y2="10" />
          </svg>
        </button>
      </div>
      </div>
      )}
      {/* How much library is on screen. It was the legend's handle as well, back when the
          key lived down here; the key is a row of chips beside the search box now, so
          this is what it says it is. */}
      {!mobileFull && (
      <div className={`map-attribution${panelOpen && isMobile ? " map-attribution--above-panel" : ""}`}>
        <span className="map-attribution-badge ambient amb-elevation-1 elevation-1">
          ✦ {entries.length} graph{entries.length !== 1 ? "s" : ""}
        </span>
      </div>
      )}

      {!mobileFull && entries.length === 0 && !loaded && (
        <div className="map-empty">Loading your graphs…</div>
      )}
      {!mobileFull && entries.length === 0 && loaded && (
        <div className="map-empty">
          No graphs yet — paste a pull request URL into the search box, or run <code>detangled --open</code> in a git repository.
        </div>
      )}
      {!mobileFull && entries.length > 0 && q !== "" && !entries.some(matches) && !indexing && (
        <div className="map-empty">No graphs match "{query}".</div>
      )}
      {/* Kept mounted even at full height, on a phone — `containerRef` is what the
          viewport-measuring ResizeObserver watches, and losing it would blind the camera
          the instant the reader backs out again. Only its expensive contents (the whole
          scene graph of nodes, groups and edges) skip rendering, since none of it can be
          seen anyway. */}
      <div
        className={`map-canvas${dragging ? " map-dragging" : ""}`}
        ref={containerRef}
        onPointerDown={camera.handlers.onPointerDown}
        onPointerMove={camera.handlers.onPointerMove}
        onPointerUp={camera.handlers.onPointerUp}
        onPointerCancel={camera.handlers.onPointerCancel}
      >
        {!mobileFull && <svg className="map-svg" width="100%" height="100%">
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
              {frames.map((f) => (
                <MapBlob
                  key={f.entry.id}
                  frame={f}
                  scale={transform.scale}
                  view={cullRect}
                  hovered={hoveredId === f.entry.id}
                  hoveredNodeId={hoveredId === f.entry.id ? hoveredNodeId : null}
                  faded={Boolean(selection) && selection?.entryId !== f.entry.id}
                  selectedNodeId={selection?.entryId === f.entry.id ? selection.nodeId : undefined}
                />
              ))}
            </g>

            {/* Labels, at constant size. Text on a map holds its size as you zoom — it's
                chrome over the terrain, not part of it — so it's projected here rather
                than counter-scaled inside the scaled group above. */}
            <g className="map-labels">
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
        </svg>}
      </div>
    </div>
  );
}
