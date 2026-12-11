import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import NodePane, { type Crumb } from "./NodePane";
import { buildGroupPaths, buildMemberOf } from "./viewGraph";
import { defaultTourId, testIds, tourReadingOrder, tourTitle } from "./tours";
import MapPlaceCard, { PlaceCardControls } from "./MapPlaceCard";
import type { GraphDetail } from "./graphDetail";
import type { MapEntry } from "./mapData";
import "./MapDetails.css";

/** What the panel is showing. `entryId` picks the graph — the panel always holds that
 *  whole graph's text — and `nodeId` is the section within it the reader is on, which
 *  scrolls into view rather than replacing everything else. */
export interface MapSelection {
  entryId: string;
  nodeId: string | null;
}

/** The tour transport: which stop the graph is on, and the handful of things that move
 *  it. Built by MapView (it is the one place that knows both the tour and the camera),
 *  and rendered here as a dock that only appears once the card itself has scrolled out
 *  of reach (see `condensed` below) — at the top of the column the Read button already
 *  starts the same tour, and a second set of transport controls sitting over it would be
 *  chrome for chrome's sake. */
export interface TourTransport {
  title?: string;
  index: number;
  total: number;
  onFirst: () => void;
  onPrev: () => void;
  onNext: () => void;
  onLast: () => void;
}

interface Props {
  entry: MapEntry;
  /** Null while the graph's content is still being fetched and laid out. The panel opens
   *  immediately on the click and fills in, rather than making the click wait. */
  detail: GraphDetail | null;
  nodeId: string | null;
  /** Follow a link inside the panel: parents, children, members, breadcrumbs, group
   *  chips. The map moves to whatever is chosen, the way tapping a related place on a map
   *  pans to it — and the panel scrolls to its section. */
  onSelectNode: (nodeId: string | null) => void;
  /** Absent wherever the divider is on screen — its document toggle is the close control
   *  there. Supplied on mobile, where the panel is a bottom sheet with no divider beside
   *  it, and is consumed only by the condensed dropdown's "Close this graph" item. */
  onClose?: () => void;
  /** Load one of the graph's tours: the camera frames its first stop. */
  onStartTour: (tourId: string, title: string) => void;
  /** The tour's step controls. Null outside a selection; MapView builds one fresh
   *  transport per selected graph whether or not a tour is loaded, since stepping is what
   *  starts one. */
  transport?: TourTransport | null;
  activeTourId?: string;
  /** Mobile only: which of the sheet's two visible-content states this is — the fixed
   *  peek height once something is selected, or the full height that hides the map. Absent
   *  on desktop, which has no such states (its own pane just opens and closes) — this is
   *  what keeps the handle and the tap-to-expand behavior below off the wider layout. */
  sheetState?: "peek" | "full";
  /** Peek only: tapping the sheet's body is how it gets to full, the way tapping Google
   *  Maps' own place card opens the detail page. */
  onExpandSheet?: () => void;
  /** Full only: back down to the peek height, so the map is on screen again without the
   *  graph having to be closed and picked afresh. The other half of `onExpandSheet`, and
   *  what the grip's pull-down does from the top of its travel. */
  onCollapseSheet?: () => void;
  /** True on either platform whenever the map and the column are actually on screen
   *  together — a phone's peek height, or the desktop split — which is the only time
   *  tethering one to the other's scroll means anything. */
  tetherAvailable?: boolean;
  /** Only offered where the toggle itself is (see `tethered` below): pans and rescales the
   *  map onto whatever section the reader has scrolled to, without touching the
   *  selection — nothing about the tether should scroll the column back. Null means the
   *  graph as a whole — the reader has scrolled back up to the card itself, past any
   *  node or group. */
  onTetherNode?: (nodeId: string | null) => void;
  /** Where the tests go in the reading order: after everything else, or each beside the
   *  code it exercises. The map's to keep, since the transport walks the same order. */
  testsLast?: boolean;
  onToggleTestsLast?: () => void;
}

/** How far down the scroller the line sits that decides which section is "the one being
 *  read" — see the tether's observer below. Shared with the tail the scroller carries
 *  under its last section (`--map-details-tail`), because the two are the same fact from
 *  opposite ends: a section counts once its top has passed this line, so the last one can
 *  only ever count if there is (1 - this) of a screen below it to scroll it up through. */
const TETHER_TRIGGER = 0.3;

const TETHERED_KEY = "detangled-tethered";

/** The tether's on/off, as the reader last left it; on for someone who never has. */
function readTethered(): boolean {
  try {
    return localStorage.getItem(TETHERED_KEY) !== "false";
  } catch {
    return true;
  }
}

/** See the note at the call site. */
const LONG_COLUMN = 40;

/** How long the transport dock lingers after the last scroll event (see `scheduleHide`
 *  below) versus after a direct tap on one of its own buttons — a tap gets the reader's
 *  attention already on the dock, so it earns a much longer hold than a passing scroll
 *  ever needs. */
const SCROLL_HOLD_MS = 1200;
const SCROLL_HOLD_BUTTON_MS = 4000;

export default function MapDetails({
  entry,
  detail,
  nodeId,
  onSelectNode,
  onClose,
  onStartTour,
  transport,
  activeTourId,
  sheetState,
  onExpandSheet,
  onCollapseSheet,
  tetherAvailable,
  onTetherNode,
  testsLast = false,
  onToggleTestsLast,
}: Props) {
  const graph = detail?.graph ?? null;
  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef(new Map<string, HTMLElement>());
  const sectionWrapperRefs = useRef(new Map<string, HTMLDivElement>());

  // Which tour the column is reading in. Declared here rather than down with the card's
  // other controls because `order` below is built from it now — the column IS the tour's
  // order, not a fixed listing the tour walks over.
  //
  // Null until the reader picks one, and resolved against the graph at every render
  // instead of frozen into the initial state: the panel opens before the graph's content
  // has arrived, and a default computed at that moment could only ever be "topological" —
  // which would then stick, even on a graph whose author wrote a cover-to-cover tour for
  // it. `defaultTourId` is what knows the difference.
  const [selectedTourId, setSelectedTourId] = useState<string | null>(null);
  const effectiveTourId = activeTourId ?? selectedTourId ?? (graph ? defaultTourId(graph) : "topological");

  // Every node of the graph, in the order the CURRENT tour reads them — the same order
  // the transport walks, because both come from tourReadingOrder. The column used to be
  // the topological sequence whatever tour was loaded, which meant the transport could
  // open on its first stop while the column opened on a different node entirely.
  //
  // Still the graph's whole text: a tour that covers only part of it reorders the column,
  // it does not shorten it (see tourReadingOrder). The panel is what the graph SAYS; the
  // tour is the order to say it in.
  const order = useMemo(
    () => (graph ? tourReadingOrder(graph, effectiveTourId, { testsLast }) : []),
    [graph, effectiveTourId, testsLast],
  );

  // The section a selection lands on. A group has none of its own (the column is a flat
  // list, and each section names the groups it is in), so picking a region on the map
  // lands on whichever of its members comes first in the current order.
  const sectionId = useMemo(() => {
    if (!graph || nodeId === null || !graph.nodes[nodeId]?.isGroup) return nodeId;
    const memberOf = buildMemberOf(graph);
    const inside = (id: string) => {
      for (let cur = memberOf.get(id); cur !== undefined; cur = memberOf.get(cur)) if (cur === nodeId) return true;
      return false;
    };
    return order.find(inside) ?? null;
  }, [graph, nodeId, order]);

  // NodePane's eyebrow wants the ancestor chain as {id, title} crumbs; buildGroupPaths
  // gives ids.
  const groupPaths = useMemo(() => {
    const crumbs = new Map<string, Crumb[]>();
    if (!graph) return crumbs;
    for (const [id, ancestors] of buildGroupPaths(graph)) {
      const trail = ancestors
        .map((gid) => graph.nodes[gid])
        .filter(Boolean)
        .map((n) => ({ id: n.id, title: n.shortTitle }));
      if (trail.length > 0) crumbs.set(id, trail);
    }
    return crumbs;
  }, [graph]);

  // Selecting something on the map scrolls the column to it instead of swapping the
  // column out — the surrounding text is the point of having the whole graph here.
  //
  // Always a jump, never an animated scroll. This is a move ASKED FOR from somewhere else
  // — a pin on the terrain, a search result, a link in the prose, a step on the transport
  // — and the reader is looking at the thing they picked, not at the column, so animating
  // a few thousand pixels of text between here and there buys nothing.
  //
  // It also costs something real. An animated scroll passes over every section in between,
  // and with the tether on the observer reports each one it passes: the selection races
  // through a dozen nodes on its way to the one that was picked, and the map lights each
  // of them in turn — a streak flowing across the terrain, ending where the reader had
  // already asked to be. A jump has no in-between to report. (The same animation was
  // already skipped on a column that had just filled in, for the different reason that a
  // smooth scroll starting on the frame the content mounts gets cancelled by the layout
  // settling under it and leaves the column parked near the top.)
  // The last position the tether's observer below reported, or `undefined` while nothing
  // is tethered. A ref because that observer is set up further down the component than this
  // effect is — and because what it records has to be readable from inside an effect that
  // React may run one, two or no renders after the selection it describes was set.
  const tetherEmittedRef = useRef<{ entryId: string; id: string | null } | null>(null);
  useEffect(() => {
    if (nodeId === null) {
      scrollRef.current?.scrollTo({ top: 0, behavior: "auto" });
      return;
    }
    // Absent while the graph is still loading; this effect runs again when `order` fills.
    const target = sectionId === null ? undefined : sectionRefs.current.get(sectionId);
    if (!target) return;

    // While tethered, the selection is usually this column's OWN doing — the observer
    // below turns whatever the reader has scrolled to into the selection, and it arrives
    // back here as a `nodeId` like any other. Scrolling to it would yank the column out
    // from under the finger that got it there.
    //
    // Compared against the last id the observer reported, not consumed as a one-shot
    // token: a selection that is already current sets no state, so no run of this effect
    // is guaranteed to happen per emission, and a token would be left standing to swallow
    // a later scroll that was genuinely asked for. An id simply stays true for as long as
    // it is where the reader is standing. Tapping that same node on the MAP is the one
    // case this also suppresses, and rightly — the column is already showing it.
    // Carrying the graph it was about, not just the id: `null` means "the card" and is a
    // perfectly ordinary thing to have tethered to, so a bare id would go on matching the
    // `null` node of the NEXT graph the reader opens and leave its column parked at the
    // old one's scroll position.
    const echo = tetherEmittedRef.current;
    if (echo && echo.entryId === entry.id && echo.id === nodeId) return;

    target.scrollIntoView({ block: "start", behavior: "auto" });

    // Then land it again, once.
    //
    // The sections above this one are skipped by `content-visibility: auto` until they
    // come near the viewport (see MapDetails.css), and a skipped section stands in at its
    // guessed height rather than its real one. So the first scroll aims at an offset
    // computed from guesses, and the moment it arrives the browser renders what is now
    // nearby at its true height and the target slides. Measured, that left a section the
    // reader had just chosen 40 pixels lower than it asked for.
    //
    // Two frames later the heights around the target are real ones, and the same request
    // lands exactly. It is a no-op when nothing moved — the element is already there —
    // and it is deliberately not a loop: one correction is what the geometry needs, and
    // anything more would fight a reader who has started scrolling.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (sectionId !== null) sectionRefs.current.get(sectionId)?.scrollIntoView({ block: "start", behavior: "auto" });
      });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
    // `entry.id` only so the tether's echo above is read against the right graph; `order`
    // already changes with every one of them, so this adds no run of its own.
  }, [nodeId, sectionId, order, entry.id]);

  const setSectionRef = (id: string, el: HTMLElement | null) => {
    if (el) sectionRefs.current.set(id, el);
    else sectionRefs.current.delete(id);
  };

  const setSectionWrapperRef = (id: string, el: HTMLDivElement | null) => {
    if (el) sectionWrapperRefs.current.set(id, el);
    else sectionWrapperRefs.current.delete(id);
  };

  const meta = detail?.graph.meta;
  const handleTourChange = useCallback((id: string) => {
    setSelectedTourId(id);
    if (graph) onStartTour(id, tourTitle(graph, id));
  }, [graph, onStartTour]);

  // Everything the actions row and the fact rows need, gathered once: the card renders
  // this at the top of the column, and the condensed dropdown below reopens the SAME
  // props on the SAME component once the card has scrolled out of reach, rather than a
  // second set of menus with its own bugs.
  const hasTests = useMemo(() => (graph ? testIds(graph).size > 0 : false), [graph]);
  const controlsProps = {
    tourId: effectiveTourId,
    onTourIdChange: handleTourChange,
    customTours: meta?.tours ?? [],
    links: meta?.links ?? [],
    // Offered only where the graph says which of its nodes are tests.
    tests: hasTests && onToggleTestsLast ? { last: testsLast, onToggle: onToggleTestsLast } : undefined,
  };


  // The card scrolls away with the text, the way a place card does — and once it has, the
  // compact bar inside it takes over so the column never stops saying what it is. Driven
  // off the card's own visibility rather than a fixed scrollTop guess: a card is one line
  // taller with a longer description, another row taller with cloud-expiry or linked-graph
  // chips, and a pixel threshold tuned against one graph's card is wrong for the next
  // one's. Watching the card itself instead means the bar takes over the instant it is
  // actually gone, and stands down the instant any part of it is back — precisely the
  // condition the reader can see, in both directions.
  const cardRef = useRef<HTMLDivElement>(null);
  const [condensed, setCondensed] = useState(false);
  // Two signals, OR'd together rather than either one alone. The observer is the normal
  // case: it fires the instant the card actually leaves the scroller, in both directions.
  // But a graph short enough that its whole text barely fills one screen can have less
  // room to scroll than the card is tall — the reader hits the very bottom with a sliver
  // of the card still overlapping the top of the viewport, and would otherwise never see
  // the bar at all. Bottoming out the scroll counts as condensed too, in that case: there
  // is nowhere further for the reader to go, so whatever of the card is still peeking in
  // is as gone as it is ever going to get.
  const cardIntersectingRef = useRef(true);
  // Whether there's a long region left to scroll through — measured, not counted: three
  // nodes of dense prose is a longer scroll than fifty one-liners, and it's the scroll the
  // transport dock is a control FOR (see the dock below), not the node count. "Long" means
  // more than one screen still left beyond the first, so a graph that fits in a glance
  // never earns a dock it has no use for.
  const [hasLongScroll, setHasLongScroll] = useState(false);
  // Reads the scroll metrics LIVE rather than off a ref the scroll handler maintains:
  // "bottomed out" is a fact about the scroller's current height, and that changes without
  // any scroll event at all — a window resize, or the detail arriving and growing the
  // column under a reader who is already parked at the end. A ref written only on scroll
  // would keep answering with whatever was true the last time a finger moved. Same for
  // `hasLongScroll`, computed alongside it from the same live measurement.
  const recomputeCondensed = useCallback(() => {
    const el = scrollRef.current;
    const atMax = el !== null && el.scrollTop >= el.scrollHeight - el.clientHeight - 1;
    setCondensed(!cardIntersectingRef.current || atMax);
    if (el) setHasLongScroll(el.scrollHeight - el.clientHeight > el.clientHeight);
  }, []);
  useEffect(() => {
    const root = scrollRef.current;
    const card = cardRef.current;
    if (!root || !card) return;
    const observer = new IntersectionObserver(([entry]) => {
      cardIntersectingRef.current = entry.isIntersecting;
      recomputeCondensed();
    }, { root, threshold: 0 });
    observer.observe(card);
    // Blank space under the last section, so it can be scrolled up far enough to become
    // the one being read. Without it the column simply stops, the last section's top
    // never gets above the trigger line (see TETHER_TRIGGER), and the tether hands the map
    // to the second-to-last node and stays there however far the reader scrolls — the one
    // node of every graph that could never be reached this way.
    //
    // Measured rather than a fixed vh: the pane is a full-height column on a desktop and
    // a half-height sheet on a phone, and "enough" is a share of THIS scroller, not of the
    // window. Exactly enough, too — at the very bottom of the scroll the last section's
    // bottom edge lands on the trigger line, which puts its top at or above it, and any
    // more than that is dead space at the end of every graph.
    const sizeTail = () => root.style.setProperty(
      "--map-details-tail",
      `${Math.round(root.clientHeight * (1 - TETHER_TRIGGER))}px`,
    );
    sizeTail();
    // The scroller changing size is the other way "bottomed out" flips with no scroll
    // event to announce it — see recomputeCondensed's own note.
    const resize = new ResizeObserver(() => { sizeTail(); recomputeCondensed(); });
    resize.observe(root);
    return () => { observer.disconnect(); resize.disconnect(); };
  }, [recomputeCondensed]);

  // The transport dock is a control for the scroll gesture itself, not for the stop the
  // reader has landed on — so it only belongs on screen while a scroll is actually
  // happening, the way a scrollbar thumb does. It lingers a moment after the last scroll
  // event rather than vanishing the instant motion stops, since a reader who just
  // scrolled to reach it needs a moment to actually tap it.
  const [scrolling, setScrolling] = useState(false);
  // `scheduleHide` only ever pushes the hide time LATER, never sooner: a tap on the dock
  // itself (see SCROLL_HOLD_BUTTON_MS below) asks for a much longer hold than a passing
  // scroll event does, and that scroll the tap's own step causes — every step re-centers
  // the reader on the new stop — would otherwise land right after the tap and clobber the
  // long hold with the short default before the reader's finger has even left the button.
  const hideAtRef = useRef(0);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A pointer resting on the dock (hovering, or a finger held down on it) is itself
  // attention on it — `scheduleHide` bails out entirely while this is true, so nothing
  // can time it out from under a reader whose hand is already there. Released by
  // `onDockRelease` below, which restarts the countdown at the long, button-tap hold.
  const dockHeldRef = useRef(false);
  const scheduleHide = useCallback((ms: number) => {
    if (dockHeldRef.current) return;
    const at = Date.now() + ms;
    if (at < hideAtRef.current) return;
    hideAtRef.current = at;
    setScrolling(true);
    if (hideTimerRef.current !== undefined) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      hideAtRef.current = 0;
      setScrolling(false);
    }, ms);
  }, []);
  const onDockEngage = useCallback(() => {
    dockHeldRef.current = true;
    hideAtRef.current = 0;
    if (hideTimerRef.current !== undefined) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = undefined;
    }
    setScrolling(true);
  }, []);
  const onDockRelease = useCallback(() => {
    dockHeldRef.current = false;
    scheduleHide(SCROLL_HOLD_BUTTON_MS);
  }, [scheduleHide]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      recomputeCondensed();
      scheduleHide(SCROLL_HOLD_MS);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (hideTimerRef.current !== undefined) clearTimeout(hideTimerRef.current);
    };
  }, [recomputeCondensed, scheduleHide]);

  // The condensed bar's control used to close the card outright; now it opens a dropdown
  // holding the same actions and fact rows the card itself carries, so scrolling down
  // doesn't strand the reader without a way to pick a different tour.
  // Rendering it is gated on `condensed` directly rather than reset in an effect: stepping a
  // tour scrolls the column to each stop, and a stop that happens to land near the top
  // would otherwise slam the dropdown shut out from under the reader. Gating the render just hides it for as long as the card is back in view, and it
  // picks up right where it was the next time the column condenses.
  const [dropdownOpen, setDropdownOpen] = useState(false);

  // The same names the tour selector itself shows, so the condensed bar's second line
  // never disagrees with what picking it open would say.
  const tourLabel = graph ? tourTitle(graph, effectiveTourId) : "Full walkthrough";

  // "Tether": pans and rescales the map onto whatever section the reader scrolls to, the
  // way stepping through walking directions carries the map along with the route. Offered
  // only while the map is actually on screen alongside the column (see `tetherAvailable`
  // at the call site) — full height, or the column collapsed, leaves nothing for a tether
  // to move.
  //
  // On unless the reader has turned it off: it's the column's most useful habit and the
  // easiest to miss behind a toggle. Their choice is remembered across graphs and visits.
  const [tethered, setTetheredState] = useState(readTethered);
  // Set when the reader switches the tether on, so it can report where they already are
  // straight away. Opening a graph with the tether already on reports nothing: the
  // selection that opened it stands until the reader scrolls.
  const tetherJustOnRef = useRef(false);
  const setTethered = useCallback((update: (t: boolean) => boolean) => {
    setTetheredState((t) => {
      const next = update(t);
      if (next && !t) tetherJustOnRef.current = true;
      try { localStorage.setItem(TETHERED_KEY, String(next)); } catch { /* not saved, still applied */ }
      return next;
    });
  }, []);
  const onTetherNodeRef = useRef(onTetherNode);
  useEffect(() => { onTetherNodeRef.current = onTetherNode; });
  useEffect(() => {
    if (!tethered || !tetherAvailable) return;
    const root = scrollRef.current;
    const card = cardRef.current;
    if (!root) return;

    // The section whose top has most recently crossed a line most of the way down the
    // scroller, not its bare top edge — a section that has only just started peeking into
    // view shouldn't steal "current" from the one still filling most of the screen. The
    // card counts as a candidate too, tagged null: while it's what's crossed that line —
    // the reader hasn't scrolled into any node or group yet — the map frames the WHOLE
    // graph, the way it does before anything inside it is selected.
    const targets = new Map<Element, string | null>();
    if (card) targets.set(card, null);
    for (const [id, el] of sectionWrapperRefs.current) targets.set(el, id);

    // Two sources for a candidate's position, because neither alone is right.
    //
    // LIVE rects, for everything currently on screen. The observer alone cannot supply
    // these: it reports a position only when a threshold is actually crossed, and a
    // column with little room to scroll — a short graph, or a phone's peek height —
    // moves through its whole scroll range without crossing one, leaving every cached
    // position at wherever it stood when the tether was switched on. Measured live, but
    // only for the handful of elements actually intersecting rather than all of a
    // three-hundred-section column, so the forced layout stays a screenful's worth.
    //
    // CACHED positions from the observer, for everything between callbacks. A group's
    // divider is a single short heading rather than a full section of prose, and on a
    // brisk scroll it can cross the line and stop intersecting between two live
    // measurements — a plain "what is crossing the line right now" check would skip
    // straight over it and hand `current` back to whichever node was already selected.
    // The cache carries it as far as the scan below still counts it on screen.
    const visible = new Set<Element>();
    // Top AND bottom, because a candidate has to still be ON SCREEN to be where the
    // reader is standing — see the scan below.
    const lastRect = new Map<string | null, { top: number; bottom: number }>();
    // The observer and the scroll listener between them fire many times over a single
    // gesture, and most of those resolve to the section that was already current.
    // Emitting anyway would re-select and re-aim the camera at the same node every time —
    // restarting the fly tween from wherever it had got to, so it never actually arrives
    // while the reader is still scrolling. Only a genuine change is worth reporting.
    // `undefined` as the initial value, since `null` is itself a real position (the card).
    let emitted: string | null | undefined = undefined;

    // Only the reader's own scrolling moves the selection. The column also scrolls when
    // the app moves it — a node picked on the map, a search result, a tour step, a link in
    // the column — and following those would replace the selection that caused the scroll
    // with whatever section passed the line on the way. So a scroll counts only inside a
    // gesture: wheel, touch, a scroll key, or a drag on the scrollbar, plus the momentum
    // that carries on after it. Pressing anything else, in the column or out of it, ends
    // the gesture, since what it starts is the app's scroll, not the reader's.
    let gestureUntil = 0;
    const now = () => performance.now();
    const inGesture = () => now() < gestureUntil;
    const beginGesture = () => { gestureUntil = now() + 1000; };
    const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
    const onKey = (e: KeyboardEvent) => { if (SCROLL_KEYS.has(e.key)) beginGesture(); else gestureUntil = 0; };
    // The scrollbar is the scroller itself; anything inside it is content, and a press on
    // content is a click that may scroll the column for the app.
    const onPointer = (e: PointerEvent) => { if (e.target === root) beginGesture(); else gestureUntil = 0; };

    const recompute = (report = inGesture()) => {
      const rootRect = root.getBoundingClientRect();
      const triggerY = rootRect.top + rootRect.height * TETHER_TRIGGER;
      for (const el of visible) {
        const id = targets.get(el);
        if (id === undefined) continue;
        const r = el.getBoundingClientRect();
        lastRect.set(id, { top: r.top, bottom: r.bottom });
      }
      let best: { id: string | null; top: number } | null = null;
      for (const [id, r] of lastRect) {
        // Past the line, and not yet gone. The second half is load-bearing in a way the
        // first is not: a scroll that jumps a long way — a scrollbar drag, a scripted
        // scrollTop, a fling — moves the column before the observer has said a word, so
        // for that one moment the only positions measured live are the ones that were on
        // screen BEFORE the jump, and every one of them is now far above. Reporting the
        // last of those would name a section the reader has left, which then reads as a
        // selection they did not make and scrolls the column to it. Waiting the extra
        // frame for the observer to catch up costs nothing and is always right.
        if (r.top > triggerY || r.bottom <= rootRect.top) continue;
        if (!best || r.top > best.top) best = { id, top: r.top };
      }
      if (!best || best.id === emitted || !report) return;
      emitted = best.id;
      tetherEmittedRef.current = { entryId: entry.id, id: best.id };
      onTetherNodeRef.current?.(best.id);
    };

    const observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const id = targets.get(e.target);
        if (id === undefined) continue;
        // The position it reports, whichever direction it crossed in — this is the whole
        // record for an element on its way out, and it is refreshed live below for as
        // long as one is still on screen.
        lastRect.set(id, { top: e.boundingClientRect.top, bottom: e.boundingClientRect.bottom });
        if (e.isIntersecting) visible.add(e.target); else visible.delete(e.target);
      }
      recompute();
    }, { root, threshold: [0, 0.25, 0.5, 0.75, 1] });
    const onScroll = () => {
      // Momentum after a wheel or a fling keeps the gesture alive for as long as it runs.
      if (inGesture()) gestureUntil = Math.max(gestureUntil, now() + 250);
      recompute();
    };
    for (const el of targets.keys()) observer.observe(el);
    // The observer speaks only at threshold crossings; the scroll listener is what keeps
    // the visible elements' positions honest in between — and, on a column short enough
    // that scrolling it end to end crosses no threshold at all, is the only thing that
    // says anything. Passive, and the work it does is one rect per on-screen section.
    root.addEventListener("scroll", onScroll, { passive: true });
    root.addEventListener("wheel", beginGesture, { passive: true });
    root.addEventListener("touchstart", beginGesture, { passive: true });
    root.addEventListener("touchmove", beginGesture, { passive: true });
    root.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    // The scroller's own geometry moves the trigger line without any scrolling: the sheet
    // going from peek to full, or a window resize.
    const resize = new ResizeObserver(() => recompute());
    resize.observe(root);
    // Once, now: switching the tether ON reports where the reader already is rather than
    // waiting for them to move first. Opening a graph with it on measures, but reports
    // nothing until the reader scrolls.
    recompute(tetherJustOnRef.current);
    tetherJustOnRef.current = false;
    return () => {
      tetherEmittedRef.current = null;
      root.removeEventListener("scroll", onScroll);
      root.removeEventListener("wheel", beginGesture);
      root.removeEventListener("touchstart", beginGesture);
      root.removeEventListener("touchmove", beginGesture);
      root.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
      resize.disconnect();
      observer.disconnect();
    };
    // As above: `order` is what actually changes per graph, and `entry.id` rides along so
    // the positions this reports are stamped with the graph they were measured in.
  }, [tethered, tetherAvailable, order, entry.id]);

  // The grip is the sheet's whole transport, and it moves it ONE STEP at a time along
  // away ↔ peek ↔ full. Pull up to open further, pull down to close further; a tap does
  // whichever step that height has most obviously left to give.
  //
  // Stepping is the point. Full height used to carry an X that closed the graph outright,
  // which meant the way out of full was a different control from the way in, and skipped
  // the height in between — a reader who had opened the sheet to read and wanted the map
  // back had to shut the graph and pick it again. Pulling down now hands back the middle
  // height it came from, and pulling down again from there puts it away.
  //
  // Swiping is additive to the tap rather than a replacement: it fires mid-gesture rather
  // than making the reader lift their finger first. What neither does is respond to a tap
  // on the sheet's BODY, which would fight a reader trying to scroll the peek height's
  // short reading area (and the tether needs exactly that scroll to keep working).
  const HANDLE_SWIPE_PX = 24;
  const atFull = sheetState === "full";
  // Up from full is a no-op: there is no height above it to give.
  const stepOpen = () => { if (!atFull) onExpandSheet?.(); };
  const stepShut = () => { if (atFull) onCollapseSheet?.(); else onClose?.(); };
  // A pull that has already stepped the sheet must not be stepped a second time by the
  // click that the very same press-and-release synthesises. It did not matter while the
  // tap and the drag both opened the sheet — the click was a no-op on an already-full
  // sheet — but now that they step in OPPOSITE directions, an upward pull would expand
  // the sheet and its own trailing click would put it straight back.
  const gestureSteppedRef = useRef(false);
  const handleDragRef = useRef<{ id: number; startY: number } | null>(null);
  const onHandlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    gestureSteppedRef.current = false;
    handleDragRef.current = { id: e.pointerId, startY: e.clientY };
    // Without capture, a swipe that carries the pointer off the handle's own small hit
    // box (which a real upward swipe always does) stops delivering pointermove to it
    // entirely — the gesture would only ever register a plain tap.
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onHandlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = handleDragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dy) <= HANDLE_SWIPE_PX) return;
    // Cleared before either call: whichever way this went, the gesture is spent, and the
    // rest of the drag must not fire it a second time — one pull is one step.
    handleDragRef.current = null;
    gestureSteppedRef.current = true;
    if (dy < 0) stepOpen();
    else stepShut();
  };
  // Keyboard activation never sets the flag (there is no pointerdown to set it), so it
  // is cleared on the way through rather than only on the next press.
  const onHandleClick = () => {
    if (gestureSteppedRef.current) {
      gestureSteppedRef.current = false;
      return;
    }
    if (atFull) stepShut();
    else stepOpen();
  };
  // A gesture that ended without ever crossing the threshold still has to let go of its
  // pointer, or the next press starts by comparing against a stale one.
  const onHandlePointerEnd = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (handleDragRef.current?.id === e.pointerId) handleDragRef.current = null;
  };

  // Wraps a transport button's own handler so pressing it — not just the scroll the step
  // causes — is what earns the dock its long hold (see SCROLL_HOLD_BUTTON_MS).
  const holdOnClick = (fn?: () => void) => () => {
    fn?.();
    scheduleHide(SCROLL_HOLD_BUTTON_MS);
  };

  // Whether the dock is actually on screen — see the render site for the reasoning
  // behind each clause. Pulled out to a plain boolean (rather than inlined at the render
  // site) so the effect below can reset `dockHeldRef` for every way this can go false,
  // including ones that unmount the dock outright (the card scrolling back into view,
  // editing opening) where no pointerleave/blur of its own would ever fire to release it.
  const dockShown = condensed && Boolean(transport && hasLongScroll && scrolling);
  useEffect(() => {
    if (!dockShown) dockHeldRef.current = false;
  }, [dockShown]);

  return (
    <aside className="map-details ambient amb-elevation-3 elevation-3" aria-label="Details">
      {/* One control at both heights. The name states what a TAP does, since that is the
          click a keyboard or a screen reader is making; the tooltip adds the pull, which
          is the same step by another route. */}
      <button
        type="button"
        className="map-details-handle map-details-handle--grip"
        onClick={onHandleClick}
        onPointerDown={onHandlePointerDown}
        onPointerMove={onHandlePointerMove}
        onPointerUp={onHandlePointerEnd}
        onPointerCancel={onHandlePointerEnd}
        title={atFull ? "Collapse to half height, or pull down" : "Expand to read, or pull down to close"}
        aria-label={atFull ? "Collapse to half height" : "Expand to read"}
      >
        {/* A real element rather than the ::after this used to be, because the recess is
            drawn by a class (`.amb-groove`) and a pseudo-element cannot carry one. */}
        <span className="map-details-grip amb-groove" aria-hidden="true" />
      </button>

      {/* The bar that lies over the top of the column.
       *
       *  It carries the graph's name once the card holding that name has scrolled out of
       *  reach, and a control that reopens the card's own actions and fact rows as a
       *  dropdown — the reader has scrolled past Read, the tour selector and
       *  everything else on the card, and this is how they stay reachable. Laid over the
       *  scroller rather than stacked above it, so text passes underneath it and nothing
       *  reflows when it fades in. */}
      <div className={`map-details-topbar${condensed ? " map-details-topbar--on" : ""}`}>
        <div className="map-details-bar-text">
          <span className="map-details-bar-title">{entry.title}</span>
          <span className="map-details-bar-subtitle">
            {tourLabel}
            {hasTests && <> · {testsLast ? "tests last" : "tests inline"}</>}
          </span>
        </div>
        {/* Pans and rescales the map onto whatever the reader has scrolled to. In the
            bar's own flex row rather than floating in its own corner — the graph-controls
            toggle already claims that corner once the bar condenses, and the two would
            otherwise sit on top of each other.

            Gated on `condensed` like everything else the bar carries. The bar is
            transparent and inert until then, but this pill draws its own background and
            border and sets `pointer-events: auto`, so without the gate it was a live
            control floating over the top of the card — offering to tether a scroll that
            has not started, in the one place the reader is not scrolling. */}
        {condensed && tetherAvailable && onTetherNode && (
          <button
            type="button"
            className={`map-details-tether-toggle${tethered ? " map-details-tether-toggle--on" : ""}`}
            onClick={() => setTethered((t) => !t)}
            aria-pressed={tethered}
            title={tethered ? "Untether the map from the text" : "Tether the map to the text"}
            aria-label={tethered ? "Untether the map from the text" : "Tether the map to the text"}
          >
            <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
<path d="M8.6 11.4a3.4 3.4 0 0 0 4.8 0l2.6-2.6a3.4 3.4 0 0 0-4.8-4.8l-1.1 1.1" />
              <path d="M11.4 8.6a3.4 3.4 0 0 0-4.8 0L4 11.2a3.4 3.4 0 0 0 4.8 4.8l1.1-1.1" />
            </svg>
            Tether
          </button>
        )}
        {condensed && (
          <button
            type="button"
            className={`map-details-dropdown-toggle${dropdownOpen ? " map-details-dropdown-toggle--open" : ""}`}
            onClick={() => setDropdownOpen((o) => !o)}
            aria-expanded={dropdownOpen}
            title="Graph controls"
            aria-label="Graph controls"
          >
            <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 8 L10 13 L15 8" />
            </svg>
          </button>
        )}
      </div>

      {condensed && dropdownOpen && (
        <div
          className={`map-details-dropdown${transport ? " map-details-dropdown--with-transport" : ""} ambient amb-elevation-3 elevation-3`}
          role="menu"
          aria-label="Graph controls"
        >
          <PlaceCardControls {...controlsProps} tether={undefined} />
          {/* Not at the peek height: the map is reachable there (tapping it deselects,
              same as everywhere else on the map route), and a second way to close the
              graph is one too many. Full height has no map to tap, so it keeps this one,
              and it is now the ONLY way out of full in a single action — the grip closes
              in steps, handing back the peek height before it puts the sheet away. */}
          {onClose && sheetState !== "peek" && (
            <button type="button" className="map-details-dropdown-close" onClick={() => { setDropdownOpen(false); onClose(); }}>
              Close this graph
            </button>
          )}
        </div>
      )}

      {/* The tour transport, moved here from the seam it used to share with every other
          graph's — this one belongs to whichever graph is actually open, so it belongs on
          the card. It only shows up while the reader is actually scrolling (see
          `scrolling` above) over a region long enough that stepping it by hand is worth a
          dock (`hasLongScroll`) — a control for a long scroll has nothing to do over a
          short one, and a dock that stayed up for as long as the reader merely lingered
          past the card would sit over the prose it's supposed to get out of the way of. It
          stays up, and clickable, even while the dropdown is open.
          (See the dropdown's own reserved bottom padding in MapDetails.css for how it
          avoids sitting underneath
          the dock.) */}
      {dockShown && transport && (
        <div
          className="map-transport ambient amb-elevation-3 elevation-3 amb-chamfer amb-mat-glass"
          role="group"
          aria-label="Tour playback"
          onPointerEnter={onDockEngage}
          onPointerLeave={onDockRelease}
          onPointerDown={onDockEngage}
          onPointerUp={onDockRelease}
          onPointerCancel={onDockRelease}
          onFocus={onDockEngage}
          onBlur={onDockRelease}
        >
          <button type="button" className="map-transport-btn" onClick={holdOnClick(transport.onFirst)} disabled={transport.index <= 0 || transport.total === 0} title="First stop" aria-label="First stop">
            <svg viewBox="0 0 20 20" width="19" height="19"><path d="M6 4 L6 16 M15 6 L9 10 L15 14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          <button type="button" className="map-transport-btn" onClick={holdOnClick(transport.onPrev)} disabled={transport.index <= 0 || transport.total === 0} title="Previous stop" aria-label="Previous stop">
            <svg viewBox="0 0 20 20" width="19" height="19"><path d="M13 5 L7 10 L13 15" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          {/* The readout's width is reserved from the TOTAL, not from what it currently
              says: the index can never have more digits than the total it counts towards,
              so "<total>/<total>" is the widest this can ever get, and holding that width
              from the first stop keeps the dock from resizing under the reader's thumb
              every time a step crosses 9, 99, 999. The characters are the unit because
              the readout is set in the mono face — see .map-transport-count. */}
          <span
            className="map-transport-count"
            style={{ "--tp-count-chars": `${String(transport.total).length * 2 + 1}` } as React.CSSProperties}
            aria-label={transport.total > 0 ? `Stop ${transport.index + 1} of ${transport.total}` : "No stops"}
          >
            <span>{transport.total > 0 ? transport.index + 1 : 0}</span>
            <span className="map-transport-count-sep" aria-hidden="true">/</span>
            <span>{transport.total}</span>
          </span>
          <button type="button" className="map-transport-btn" onClick={holdOnClick(transport.onNext)} disabled={transport.index >= transport.total - 1 || transport.total === 0} title="Next stop" aria-label="Next stop">
            <svg viewBox="0 0 20 20" width="19" height="19"><path d="M7 5 L13 10 L7 15" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          <button type="button" className="map-transport-btn" onClick={holdOnClick(transport.onLast)} disabled={transport.index >= transport.total - 1 || transport.total === 0} title="Last stop" aria-label="Last stop">
            <svg viewBox="0 0 20 20" width="19" height="19"><path d="M14 4 L14 16 M5 6 L11 10 L5 14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>
      )}

      {/* Past this many sections the column is long enough that having the browser skip
          the ones nobody is looking at is worth the imprecision it costs a scroll — see
          the note on `.map-details--long` in MapDetails.css. Below it, the column is a
          few screens of text that was never the problem. */}
      <div className={`map-details-scroll${order.length > LONG_COLUMN ? " map-details--long" : ""}`} ref={scrollRef}>
        {/* The card is the head of the COLUMN, not a bar above it: it scrolls away with
            the text the way a place card does, and the bar above takes over its name.
            `cardRef` is what decides when that handoff happens — see the effect above. */}
        {/* Inert while the dropdown is open, because the dropdown renders the SAME
            PlaceCardControls: for as long as both are mounted there are two of every
            action, two tour selectors, each with the same accessible
            name, and a screen reader or a Tab key would walk the one scrolled out of
            sight. Not unmounted — the card is what gives the scroller its height above
            the text, and taking it out from under a reader who is parked below it would
            jump the column. `inert` leaves the layout exactly as it is and takes the
            subtree out of the accessibility tree and the focus order, which is the whole
            of the problem. It also observes as normal, so the condensed handoff that put
            the dropdown there in the first place keeps working. */}
        <div ref={cardRef} inert={condensed && dropdownOpen}>
          <MapPlaceCard
            graph={graph}
            fallbackTitle={entry.title}
            nodeCount={entry.nodeCount}
            onOpenNode={onSelectNode}
            {...controlsProps}
            // On the card, where the rest of the graph's actions are. The bar's pill
            // still exists for once the card has scrolled away — but the pill only
            // appears when it has, so without this the only way to find the toggle was
            // to scroll past everything it applies to.
            tether={tetherAvailable && onTetherNode ? { on: tethered, onToggle: () => setTethered((t) => !t) } : undefined}
          />
        </div>

        {!graph && <p className="map-details-pending">Loading…</p>}

        {graph && order.map((id) => {
          const n = graph.nodes[id];
          if (!n) return null;
          const groupPath = groupPaths.get(id);
          return (
            <div
              key={id}
              ref={(el) => setSectionWrapperRef(id, el)}
              data-node-id={id}
              className={`map-details-section${id === sectionId ? " map-details-section--current" : ""}`}
            >
              <NodePane
                ref={(el) => setSectionRef(id, el)}
                node={n}
                graph={graph}
                groupPath={groupPath}
                parents={n.parents.map((p) => graph.nodes[p]).filter(Boolean)}
                children={n.children.map((c) => graph.nodes[c]).filter(Boolean)}
                onSelect={onSelectNode}
              />
            </div>
          );
        })}

      </div>
    </aside>
  );
}

