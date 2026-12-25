import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { byOpened, loadMapEntries, type MapEntry } from "./mapData";
import { api, hasApi } from "./api";
import { getLoadError } from "./storage";
import { getDetail, requestDetail, requestNodeIndex, nodeIndexSettled, clearDetail } from "./graphDetail";
import MapDetails, { type MapSelection } from "./MapDetails";
import MapSearch, { type PrHit, type SearchHit, type SearchSection } from "./MapSearch";
import MapMenu from "./MapMenu";
import { fitAround, frameBox, frameGraph, framePlace, wholeMapFit } from "./mapFraming";
import RingCard from "./RingCard";
import { reachedFrom, ringLayoutOf, sliceAt } from "./ringLayout";
import { clickTarget, cullRectFor, placeAt, placeTitles, titleSeedsFor, visibleFrames } from "./mapScene";
import { panesFor, readCamera, readSplit, saveCamera, saveSplit, type MapSplit } from "./mapPanes";
import { useMapRoute } from "./useMapRoute";
import { useOpenPr, type Status } from "./useOpenPr";
import { useRemoval } from "./useRemoval";
import { useTour } from "./useTour";
import MapControls from "./MapControls";
import MapTerrain from "./MapTerrain";
import { useMapCamera } from "./useMapCamera";
import { DETAIL_FROM_PX, fitOf, packEntries, type Frame, type Transform } from "./mapGeometry";
import { graphsMatching, normalized, searchSections, suggestions } from "./searchSections";
import { isLite } from "./perf";

import "./MapView.css";
import "./MapRings.css";

interface Props {
  /** Where the map was pointed when this route was entered, out of the URL. A graph, and
   *  optionally a node or region inside it. */
  initialSelection?: { entryId: string; nodeId: string | null } | null;
  /** Goes up each time the route is arrived at again (Back, Forward), so that a place the
   *  map was sent to before is somewhere it can be sent to twice. */
  visit?: number;
  /** Report where the map is now pointed, so the route can carry it. `push` is set for a
   *  move the reader chose deliberately — a blob, a search result — and left off for one
   *  that merely followed something else, so Back walks the reading path rather than
   *  every camera move. */
  onSelectionChange?: (sel: { entryId: string; nodeId: string | null } | null, push: boolean) => void;
}

/** What the panel will cover once it opens, at the size it opens to. */
function openInsets(viewport: { w: number; h: number }, isMobile: boolean) {
  const { insetLeft, insetBottom } = panesFor(viewport, isMobile, true, "split");
  return { l: insetLeft, b: insetBottom };
}

/** Less map than this beside the panel is not worth moving the camera for. */
const MAP_MIN_PX = 120;

export default function MapView({
  initialSelection = null,
  visit = 0,
  onSelectionChange,
}: Props) {
  const [entries, setEntries] = useState<MapEntry[]>([]);
  const [recentId, setRecentId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 0,
    h: typeof window !== "undefined" ? window.innerHeight : 0,
  }));
  const hasFitRef = useRef(false);

  // The gesture handlers the camera hands back are stable, so the tap and hover it reports
  // are routed through refs rather than named as dependencies. Assigned below, once the
  // things they call exist.
  const onTapRef = useRef<(x: number, y: number) => void>(() => {});
  const onHoverRef = useRef<(x: number, y: number) => void>(() => {});
  const camera = useMapCamera(containerRef, {
    onTap: (x, y) => onTapRef.current(x, y),
    onHover: (x, y) => onHoverRef.current(x, y),
  });
  const { transform, transformRef, jumpTo, flyTo, zoomAbout, dragging } = camera;

  const [query, setQuery] = useState("");
  // Node titles are indexed only once the reader actually reaches for the search box:
  // it's one fetch per graph, and a reader who never searches should never pay for it.
  const [searchEngaged, setSearchEngaged] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  /** What the pointer is over: a graph, and the region or node inside it if those are
   *  showing. The rim follows the pointer (see MapBlob), and this is what tells it which
   *  shape to draw. hitTest already works it out to decide what a click would open;
   *  hovering just keeps the answer. */
  const [hovered, setHovered] = useState<MapSelection | null>(null);
  /** Where the pointer last was, so the answer above can be asked again when the map moves
   *  under a pointer that hasn't. Zooming with the wheel fires no pointer event at all, so
   *  without this a rim taken at overview altitude — where there is nothing under the
   *  cursor but the whole landmass — stays wrapped around the graph for the entire descent
   *  through the regions it should have moved on to. */
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  // Bumped when a detail load settles — the detail cache lives outside React, so this is
  // what tells the render pass to look again.
  const [detailTick, setDetailTick] = useState(0);
  const [selection, setSelection] = useState<MapSelection | null>(null);
  /** When each graph was last opened on this page. "Recent" in the search box and the
   *  drawer's order go by this first. Not the entry's own `recency`, which the terrain is
   *  packed by: opening a graph must not move the map under the reader. */
  const [openedAt, setOpenedAt] = useState<Record<string, number>>({});
  // Set when something should be flown to as soon as everything it needs exists: a newly
  // created graph, which has no place in the pack at the moment it's asked for, or a
  // search result inside a graph whose interior hasn't been loaded yet.
  const [pendingFocus, setPendingFocus] = useState<MapSelection | null>(null);
  /** Whether the open graph is drawn with the code it reaches around it, and the group of
   *  that code whose card is open. A group is named by its folder, which another graph may
   *  have too, so it is kept with the graph it was picked in. */
  const [ringsOn, setRingsOn] = useState(false);
  const [ringPick, setRingPick] = useState<{ entryId: string; slice: string } | null>(null);
  const [split, setSplit] = useState<MapSplit>(readSplit);
  const [status, setStatus] = useState<Status | null>(null);

  // The graphs on this device. After the first paint rather than before it: drawing the
  // shape of each one takes a moment on a large library.
  useEffect(() => {
    clearDetail();
    hasFitRef.current = false;
    const { entries: all, unreadable } = loadMapEntries();
    setEntries(all);
    setRecentId(all[0]?.id ?? null);
    setLoaded(true);
    if (unreadable.length > 0) {
      setStatus({
        text: `${unreadable.length === 1 ? "A graph" : `${unreadable.length} graphs`} could not be read: ${unreadable.join(", ")}`,
        error: true,
      });
    }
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
  // The sheet at its full height, on a phone: the map underneath is not just covered but
  // entirely beside the point until the reader backs out of it, the way Google Maps'
  // detail page replaces the map screen rather than leaving a sliver of it in view. Both
  // the header (the search box would otherwise float above the sheet regardless of its
  // height, since it stacks above the sheet's own z-index) and the map canvas itself skip
  // rendering here, for that reason and to stop paying for a scene that cannot be seen.
  const mobileFull = isMobile && panelOpen && split === "text";
  const { panelPx, sheetPx, insetLeft, insetBottom } = panesFor(viewport, isMobile, panelOpen, split);
  // Read by anything computing a camera move outside the render pass, which must NOT work
  // the insets out again: a camera move started before this render committed must still
  // centre against whatever was actually on screen a moment ago.
  // Declared above every effect that reads it, so it is current by the time they run.
  const insetRef = useRef({ l: insetLeft, b: insetBottom });
  useEffect(() => { insetRef.current = { l: insetLeft, b: insetBottom }; });
  const viewportRef = useRef(viewport);
  useEffect(() => { viewportRef.current = viewport; });

  useEffect(() => {
    saveSplit(split);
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
  // away: a collapsed column that stayed collapsed would make every later click on the
  // terrain do nothing visible.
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
  const q = normalized(query);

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
  useEffect(() => {
    if (currentId === null) return;
    setOpenedAt((cur) => ({ ...cur, [currentId]: Date.now() }));
    // The library drops what goes unopened for months, so it has to hear of this. Nothing
    // here waits on the answer, and a missed one costs a day of that.
    if (hasApi()) api("/api/local/opened", { method: "POST", body: { id: currentId } }).catch(() => {});
  }, [currentId]);

  const sections = useMemo<SearchSection[] | null>(() => {
    void detailTick; // the node index lives outside React, like the details do
    if (q) return searchSections(query, entries, currentId, hasApi());
    // Only once the reader has actually reached for the box, which is also what starts the
    // rest of the library loading.
    return searchEngaged ? suggestions(entries, openedAt) : null;
  }, [q, query, entries, detailTick, searchEngaged, currentId, openedAt]);

  // Search dims rather than removes non-matching blobs — pulling them out of `placed`
  // would repack the survivors and yank the camera's sense of "where things are";
  // dimming keeps every blob's position stable while still narrowing focus.
  //
  // A graph stays lit if the query found anything IN it, not just if its own name
  // matched: dimming the one graph a node search just found would be the search putting
  // out the light it was holding.
  const litIds = useMemo(() => {
    void detailTick;
    return q ? graphsMatching(query, entries) : null;
  }, [q, query, entries, detailTick]);
  const matches = useCallback(
    (entry: MapEntry) => litIds === null || litIds.has(entry.id),
    [litIds],
  );
  const indexing = useMemo(() => {
    void detailTick; // settling an index is what bumps this; the index itself isn't state
    return searchEngaged ? entries.some((e) => !nodeIndexSettled(e.id)) : false;
  }, [searchEngaged, entries, detailTick]);
  // Where the camera has to be to see the whole library at once. Pulled out of the mount
  // effect so the toolbar can ask for it too: the opening view was previously computed
  // once and then unreachable, and getting back to it meant twenty wheel ticks.
  const wholeMapTransform = useCallback((): Transform | null => {
    const rect = containerRef.current?.getBoundingClientRect();
    return rect ? wholeMapFit(placed, rect.width, rect.height) : null;
  }, [placed]);

  // Fit the whole pack once, the first time there's something to fit — later entries
  // streaming in don't re-fit (that would yank the camera out from under a reader who's
  // already started panning around). A camera saved earlier in the session wins over the
  // fit: a reload should put the reader back where they were standing.
  useEffect(() => {
    if (hasFitRef.current || placed.length === 0) return;
    const fit = wholeMapTransform();
    if (!fit) return;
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
    const handle = window.setTimeout(() => saveCamera(transform), 350);
    return () => window.clearTimeout(handle);
  }, [transform]);

  const frames = useMemo<Frame[]>(() => {
    void detailTick; // detail lives outside React; this is the dependency that re-reads it
    return visibleFrames(placed, transform, viewport, matches, isLite());
  }, [placed, transform, viewport, matches, detailTick]);

  // Read by the hit test, which runs from a pointer event rather than from a render and
  // must not pin the frames of the render that installed its handler.
  const framesRef = useRef<Frame[]>(frames);
  useEffect(() => { framesRef.current = frames; });

  const titles = useMemo(
    () => placeTitles(frames, transform, viewport, insetLeft),
    [frames, transform, viewport, insetLeft],
  );
  // Mirrored for hitTest, which is stable and reads everything through refs.
  const titlesRef = useRef(titles);
  useEffect(() => { titlesRef.current = titles; });

  const cullRect = useMemo(() => cullRectFor(transform, viewport), [transform, viewport]);
  const titleSeeds = useMemo(
    () => titleSeedsFor(titles, transform.x, transform.y),
    [titles, transform.x, transform.y],
  );

  // Fetch the interior of anything the reader has flown close enough to see inside of.
  // Gated on being on screen (frames is already culled), past the prefetch threshold,
  // and not dimmed by search — a graph the reader has filtered out needn't be laid out.
  useEffect(() => {
    for (const f of frames) {
      if (f.dimmed || f.detail || f.emojiPx < DETAIL_FROM_PX) continue;
      requestDetail(f.entry, () => setDetailTick((n) => n + 1));
    }
  }, [frames]);

  const hitTest = useCallback((clientX: number, clientY: number): MapSelection | null => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return placeAt(clientX - rect.left, clientY - rect.top, transformRef.current, framesRef.current, titlesRef.current);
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
  const focusRef = useRef({ placed, viewport, isMobile, selection, split, ringsOn });
  useEffect(() => { focusRef.current = { placed, viewport, isMobile, selection, split, ringsOn }; });

  // The camera half of "focus this entity" — no selection, no panel state, just where the
  // transform ends up. Split out so "tether" (see the details panel's own toggle) can
  // move the map off a text-pane scroll without also re-selecting the node: the normal
  // path's setSelection is what scrolls the column TO a node in the first place, and
  // running that off the column's own scroll would fight the reader's finger.
  const frameEntity = useCallback((entryId: string, nodeId: string | null, { tethered = false, opens = false, ringed = focusRef.current.ringsOn }: {
    /** The camera is following the column's scroll. */
    tethered?: boolean;
    /** The panel opens with this move, if it is closed or put away. */
    opens?: boolean;
    ringed?: boolean;
  } = {}) => {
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
    // is about to appear lands its target off to one side for the length of the slide. And
    // one that makes room for a panel that stays shut leaves it off to one side for good.
    const { viewport: vp, isMobile: stacked, selection: cur, split: curSplit } = focusRef.current;
    const opening = opens && (cur === null || curSplit === "map");
    const { l, b } = opening ? openInsets(vp, stacked) : insetRef.current;
    const pane = { l, w: Math.max(1, vp.w - l), h: Math.max(1, vp.h - b) };
    if (pane.w < MAP_MIN_PX) return;

    // With the rings on, what is picked is framed with all it reaches.
    const rings = ringed && detail ? ringLayoutOf(detail) : null;
    if (rings && detail) {
      const reached = reachedFrom(detail, nodeId);
      const lit = reached && rings.slices.filter((c) => c.places.some((p) => reached.has(p.id)));
      const node = detail.nodes.find((n) => n.id === nodeId);
      if (!lit) { flyTo(frameBox(f, detail, rings.bounds, pane)); return; }
      if (lit.length && node) {
        const r = detail.nodeRadius * 2;
        const all = [...lit.map((c) => c.bounds), { x0: node.x - r, y0: node.y - r, x1: node.x + r, y1: node.y + r }];
        flyTo(frameBox(f, detail, {
          x0: Math.min(...all.map((b) => b.x0)), y0: Math.min(...all.map((b) => b.y0)),
          x1: Math.max(...all.map((b) => b.x1)), y1: Math.max(...all.map((b) => b.y1)),
        }, pane));
        return;
      }
    }

    const to = nodeId === null || !detail
      ? frameGraph(f, pane)
      : framePlace(f, detail, nodeId, pane, transformRef.current.scale);
    // Named something the terrain has no answer for: the column carries a section for every
    // group heading, but a group whose outline failed to trace is not drawn.
    //
    // A deliberate pick — a tap, a search hit, a tour stop — falls back to the whole graph,
    // which is at least an answer to a question someone asked. A FOLLOW must not: it fires
    // off the scroll, several times a screenful, and hauling the camera out to the whole
    // graph and back in at the next section that does resolve is exactly the
    // zoom-out-between-nodes the reader sees. Hold instead — the map is already showing the
    // part of the graph they were reading a moment ago, which is the truest thing it can
    // say about a heading it cannot draw.
    if (!to && tethered) return;
    flyTo(to ?? frameGraph(f, pane));
    // Every input this reads comes out of a ref, so the callback itself never changes
    // identity. A camera that animates writes the transform every frame, and a
    // callback that changed with it would rebuild everything that depends on it (the
    // tour transport among them) sixty times a second.
  }, [flyTo, transformRef]);

  // Fill the map pane with the chosen entity, AND make it the selection: the column
  // scrolls to it (MapDetails reads `nodeId` off the selection) and the panel opens if it
  // wasn't already. Everything that answers a tap — a pin, a search result, a related-node
  // link — wants both; only "tether" wants the camera move alone.
  const focusEntity = useCallback((entryId: string, nodeId: string | null, jump?: MapSelection["jump"]) => {
    // Read before setSelection below overwrites it: this is what the panel looked like a
    // moment ago, which is exactly "was anything open" — see openColumn's own note on why
    // that distinction matters on a phone.
    const wasClosed = focusRef.current.selection === null;
    setSelection({ entryId, nodeId, jump });
    openColumn(wasClosed);
    frameEntity(entryId, nodeId, { opens: true });
  }, [openColumn, frameEntity]);

  const {
    tour, testsLast, startTour, stopTour, stopTourElsewhere, toggleTestsLast,
  } = useTour(focusEntity);

  /** "Go to this node of whatever graph the panel is showing" — stable, because it reads
   *  the selection out of the same ref focusEntity does.
   *
   *  It has to be. The details panel hands this straight down to the markdown renderer as
   *  part of the component map that turns [label](node:id) into a working link, and
   *  react-markdown re-parses a document whenever that map changes identity. Written
   *  inline, it changed on every render — and this component re-renders on every frame of
   *  every camera move, so panning the map re-parsed the prose of every node on screen,
   *  sixty times a second. */
  const selectNodeHere = useCallback((nodeId: string | null, from?: string | null) => {
    const entryId = focusRef.current.selection?.entryId;
    if (entryId) focusEntity(entryId, nodeId, { from });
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
    frameEntity(entryId, nodeId, { tethered: true });
  }, [frameEntity]);

  /** The slice of the open graph's rings under a point, while they are on and if what is
   *  selected reaches it. */
  const ringHit = useCallback((clientX: number, clientY: number): string | null => {
    const { selection: cur, ringsOn: on, placed: all } = focusRef.current;
    const p = on && cur ? all.find((x) => x.entry.id === cur.entryId) : undefined;
    const detail = p && getDetail(p.entry.id);
    const rings = detail && ringLayoutOf(detail);
    const rect = containerRef.current?.getBoundingClientRect();
    if (!p || !detail || !rings || !rect) return null;
    const { scale, x, y } = transformRef.current;
    const { fit, dcx, dcy } = fitOf(p.size, detail);
    const lx = ((clientX - rect.left - x) / scale - p.x) / fit + dcx;
    const ly = ((clientY - rect.top - y) / scale - p.y) / fit + dcy;
    const slice = sliceAt(rings, lx, ly);
    const reached = reachedFrom(detail, cur!.nodeId);
    return slice && (!reached || slice.places.some((p) => reached.has(p.id))) ? slice.id : null;
  }, [transformRef]);

  const toggleRings = useCallback(() => {
    const on = !focusRef.current.ringsOn;
    setRingsOn(on);
    setRingPick(null);
    const cur = focusRef.current.selection;
    if (cur) frameEntity(cur.entryId, cur.nodeId, { ringed: on });
  }, [frameEntity]);

  const handleMapClick = useCallback((clientX: number, clientY: number) => {
    const hit = hitTest(clientX, clientY);
    // The rings lie under the graphs, and reach over the ground of the ones around.
    const ring = hit ? null : ringHit(clientX, clientY);
    setRingPick(ring && selection ? { entryId: selection.entryId, slice: ring } : null);
    if (ring) return;
    const target = clickTarget(selection, hit);
    if (target) { focusEntity(target.entryId, target.nodeId, {}); return; }
    if (!selection) return;
    // Off the graph and onto open ground: let go of it and step back a little. Ends any
    // running tour too: with the card gone there is nothing left to control it by.
    setSelection(null);
    stopTour();
    zoomOut();
  }, [selection, hitTest, ringHit, focusEntity, stopTour, zoomOut]);

  const applyHover = useCallback((x: number, y: number) => {
    const hit = hitTest(x, y);
    setHovered((cur) => (cur?.entryId === hit?.entryId && cur?.nodeId === hit?.nodeId ? cur : hit));
  }, [hitTest]);

  // The map moving is as good as the pointer moving: what is under the cursor changes
  // either way, and a wheel zoom is the common case of the first with none of the second.
  useEffect(() => {
    const p = pointerRef.current;
    if (p) applyHover(p.x, p.y);
  }, [applyHover, transform, detailTick]);

  // The gestures themselves live in useMapCamera; these are the two things it hands
  // back to the view, wired through the refs the hook reads so its own handlers never
  // change identity.
  useEffect(() => {
    onTapRef.current = handleMapClick;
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

  // [ ] always shows the whole pull request: the open graph, or with none open the one
  // last opened. Only the camera moves. The reader is still on the node they were reading,
  // and the column stays on it, so a glance at the whole map costs them nothing.
  const fitToScreen = useCallback(() => {
    const targetEntryId = selection?.entryId ?? [...entries].sort(byOpened(openedAt))[0]?.id;
    if (targetEntryId) frameEntity(targetEntryId, null);
  }, [selection, openedAt, entries, frameEntity]);

  /** Back up to the whole library — the view the map opened on. Clears the selection on the
   *  way: "show me everything" and "keep this one graph's card open" are different
   *  requests, and the panel would otherwise cover a third of what was just asked for. */
  const showWholeMap = useCallback(() => {
    setSelection(null);
    stopTour();
    const fit = wholeMapTransform();
    if (fit) flyTo(fit);
  }, [wholeMapTransform, stopTour, flyTo]);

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
    setSelection({ entryId: hit.entryId, nodeId: hit.nodeId, jump: {} });
    setPendingFocus({ entryId: hit.entryId, nodeId: hit.nodeId });
  }, [openColumn]);

  const openPr = useOpenPr(setStatus, useCallback((entry: MapEntry) => {
    setEntries((prev) => [...prev.filter((e) => e.id !== entry.id), entry]);
    setQuery("");
    setMenuOpen(false);
    pickResult({ kind: "graph", entryId: entry.id, nodeId: null, title: entry.title });
  }, [pickResult]));

  const onSearchPick = useCallback((hit: SearchHit) => {
    if (hit.kind === "pr") void openPr(hit as PrHit);
    else pickResult(hit);
  }, [openPr, pickResult]);

  const { note: removalNote, clearNote: clearRemovalNote, remove: removeGraph } = useRemoval({
    entries,
    setEntries,
    onRemoved: useCallback((id: string) => {
      setPendingFocus((cur) => (cur?.entryId === id ? null : cur));
      if (focusRef.current.selection?.entryId !== id) return;
      setSelection(null);
      stopTour();
    }, [stopTour]),
  });

  // A selected graph loads its interior whatever the altitude: the panel's card is built
  // from the graph's own meta, which only arrives with the detail.
  useEffect(() => {
    if (!selection) return;
    const entry = entries.find((e) => e.id === selection.entryId);
    if (entry) requestDetail(entry, () => setDetailTick((n) => n + 1));
  }, [selection, entries]);

  const openDetail = selection ? getDetail(selection.entryId) : null;
  const openRings = openDetail && ringLayoutOf(openDetail);
  const openNodeId = selection?.nodeId;
  const openReached = useMemo(() => (openDetail ? reachedFrom(openDetail, openNodeId) : null), [openDetail, openNodeId]);
  const pickedSlice = ringPick && ringPick.entryId === selection?.entryId ? ringPick.slice : null;
  // Picked before the selection moved on, a group may hold nothing the new one reaches.
  const pickedRing = (ringsOn && openRings?.slices.find((c) => c.id === pickedSlice && (!openReached || c.places.some((p) => openReached.has(p.id))))) || null;

  const selectedEntry = selection ? entries.find((e) => e.id === selection.entryId) ?? null : null;



  useMapRoute({
    selection, initialSelection, visit, loaded, onSelectionChange,
    hasGraph: useCallback((entryId: string) => entries.some((e) => e.id === entryId), [entries]),
    onArrive: useCallback((sel: MapSelection) => {
      stopTourElsewhere(sel.entryId);
      setSelection(sel);
      setPendingFocus(sel);
    }, [stopTourElsewhere]),
    onBareMap: useCallback(() => {
      setSelection(null);
      setPendingFocus(null);
      stopTour();
    }, [stopTour]),
    onMissing: useCallback(() => {
      setSelection(null);
      setStatus((cur) => cur ?? { text: "The graph this link names is not on this map.", error: true });
    }, []),
  });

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
    flyTo(fitAround(targets, { l, w: Math.max(1, rect.width - l), h: Math.max(1, rect.height - b) }));
    // Keyed on WHICH graphs are lit, not on the query: refining "pho" to "phot" with the
    // same one graph matching is not a new destination.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- litKey stands in for litIds; frames must not retrigger this
  }, [litKey]);

  const ringState = useMemo(() => ({ picked: pickedSlice }), [pickedSlice]);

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
        // Beside the map, the collapse button next to the search box puts the panel away,
        // so the title bar carries no second control. A phone's sheet has no such button,
        // and closes from its own.
        onClose={panelOpen && !isMobile ? undefined : () => { setSelection(null); stopTour(); }}
        onStartTour={(tourId) => startTour(selection.entryId, tourId)}
        activeTourId={tour?.entryId === selectedEntry.id ? tour.tourId : undefined}
        // Mobile only: the sheet's own two states with content on screen, and the steps
        // between them. The grip walks the pair in both directions — full is a step down to
        // peek, not a way out.
        sheetState={isMobile && panelOpen ? (split === "text" ? "full" : split === "split" ? "peek" : undefined) : undefined}
        onExpandSheet={() => setSplit("text")}
        onCollapseSheet={() => setSplit("split")}
        // Both platforms, whenever the map and the column are actually on screen
        // together — a phone's peek height counts same as the desktop split, and full
        // height (map gone) or collapsed (column gone) don't, since there is nothing
        // left for a tether to move relative to the other.
        tetherAvailable={panelOpen && split === "split"}
        onTetherNode={tetherNodeHere}
        testsLast={testsLast}
        onToggleTestsLast={toggleTestsLast}
      />
    );

  }, [selection, selectedEntry, detailTick, panelOpen, isMobile, tour,
      selectNodeHere, startTour, stopTour, split, tetherNodeHere, testsLast, toggleTestsLast]);

  return (
    <div
      className="map-view"
      data-split={panelOpen ? split : undefined}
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
            {status && (
              <div className={`map-pr-status ambient amb-elevation-1 elevation-1${status.error ? " map-pr-status--error" : ""}`} role="status">
                <span>{status.text}</span>
                {status.error && (
                  <button type="button" className="map-pr-status-close" onClick={() => setStatus(null)} aria-label="Dismiss">×</button>
                )}
              </div>
            )}
            {/* Put away here means "map": selection kept, panel off screen. Picking
                anything brings it back (see openColumn). */}
            {!isMobile && panelOpen && split !== "map" && (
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
        onClose={() => { setMenuOpen(false); clearRemovalNote(); }}
        onRemove={hasApi() ? (id) => void removeGraph(id) : undefined}
        note={removalNote}
        onOpenPr={hasApi() ? (ref) => void openPr(ref) : undefined}
        entries={entries}
        openedAt={openedAt}
        activeEntryId={selection?.entryId ?? null}
        onPick={(entryId) => {
          setMenuOpen(false);
          stopTourElsewhere(entryId);
          pickResult({ kind: "graph", entryId, nodeId: null, title: "" });
        }}
      />
      {detailsPanel}
      {!mobileFull && (
        <MapControls
          abovePanel={panelOpen && isMobile}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          onFit={fitToScreen}
          onWholeMap={showWholeMap}
          rings={openRings ? { on: ringsOn, onToggle: toggleRings } : undefined}
        />
      )}
      {!mobileFull && pickedRing && (
        <RingCard
          slice={pickedRing}
          reached={openReached}
          change={openDetail?.graph.meta.change}
          codebase={openDetail?.graph.reach?.files}
          capped={!!openDetail?.graph.reach?.capped}
          onClose={() => setRingPick(null)}
        />
      )}
      {/* How much library is on screen. */}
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
          {getLoadError()
            ? <>Your graphs could not be loaded ({getLoadError()}). Reload the page to try again.</>
            : <>No graphs yet — paste a pull request URL into the search box, or run <code>detangled --open</code> in a git repository.</>}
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
        // Off the map nothing is under the pointer, however the map moves: reading with it
        // tethered would otherwise light whatever passes where the pointer last was.
        onPointerLeave={() => { pointerRef.current = null; setHovered(null); }}
      >
        {!mobileFull && (
          <MapTerrain
            frames={frames}
            titles={titles}
            titleSeeds={titleSeeds}
            transform={transform}
            cullRect={cullRect}
            selection={selection}
            hovered={hovered}
            rings={ringsOn ? ringState : null}
          />
        )}
      </div>
    </div>
  );
}
