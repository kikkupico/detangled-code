import Markdown from "react-markdown";

// The map's place card — the head of the details panel.
//
// A graph on the map is a place, and this is what a place card looks like once you stop
// treating it as a title bar: the name, one line saying what it is and how big, and then
// the handful of things you actually came to do with it, as labelled round buttons rather
// than as glyphs hidden along a strip. Everything that is a FACT about the graph — which
// reading order is loaded, what it links to — is a row below the buttons, with a leading
// icon, the way an address or a phone number is.
//
// It is deliberately NOT `Header.tsx`, the explorer's title bar; the map wants a different
// shape. What it does keep are the tour menu's class names (`header-tour-selector-btn`,
// `header-menu--selector`, `header-menu-item`), because those name an interaction contract
// — a button that opens a list of reading orders — that the map shares with the explorer.
//
// The actions row and the fact rows (`PlaceCardControls`) are exported separately from
// the head (name, subtitle, description): once the card has scrolled out of view, the
// condensed bar above the column reopens the same controls in a dropdown (see
// MapDetails), and that dropdown renders this exact component rather than a second copy
// of it — one set of menus, open in two places.
import { useEffect, useMemo, useState } from "react";
import type { Graph, CustomTour, GraphLink } from "./types";
import "./TourMenu.css";
import ChangeSummary from "./ChangeSummary";
import { changeRows } from "./changeRows";
import "./MapPlaceCard.css";

export interface PlaceCardControlsProps {
  tourId: string;
  onTourIdChange: (id: string) => void;
  customTours: CustomTour[];

  links: GraphLink[];

  /** The "keep the map on what I'm reading" toggle, where there is a map beside the
   *  column for it to move. One of the graph's actions like the rest of this row, so it
   *  is on the card from the moment the card is: the toggle used to exist only on the
   *  condensed bar, which meant the one way to find it was to scroll past everything it
   *  applies to. Absent on the dropdown's copy of this row — the bar's own pill is
   *  directly above it there, and two of the same switch a centimetre apart is one too
   *  many. */
  tether?: { on: boolean; onToggle: () => void };

  /** Where the tests go in whichever order is chosen: after everything else, or each
   *  beside the code it exercises. Absent on a graph that does not say which nodes are
   *  tests. */
  tests?: { last: boolean; onToggle: () => void };
}

interface Props extends PlaceCardControlsProps {
  graph: Graph | null;
  /** The map entry's title — the card has a name to show before the content arrives. */
  fallbackTitle: string;
  nodeCount: number;
  editing?: boolean;
  /** Opens a node of this graph: a change in the summary is a way in. */
  onOpenNode?: (nodeId: string) => void;
  /** The column's reading order, which the summary lists the changes in. */
  order?: string[];
}

const caret = (
  <svg viewBox="0 0 20 20" width="12" height="12" aria-hidden="true">
    <path d="M6 8 L10 12 L14 8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/* The action glyphs. Round, filled-outline, 20px — one visual family, so the row reads as
   a row of five equivalent things rather than five borrowed icons. */
const icons = {
  route: (
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="5" cy="5" r="2" />
      <circle cx="15" cy="15" r="2" />
      <path d="M5 7v3a3 3 0 0 0 3 3h4" />
    </svg>
  ),
  tether: (
    <svg viewBox="0 0 20 20" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
<path d="M8.6 11.4a3.4 3.4 0 0 0 4.8 0l2.6-2.6a3.4 3.4 0 0 0-4.8-4.8l-1.1 1.1" />
      <path d="M11.4 8.6a3.4 3.4 0 0 0-4.8 0L4 11.2a3.4 3.4 0 0 0 4.8 4.8l1.1-1.1" />
    </svg>
  ),
  tests: (
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7.5 3h5" />
      <path d="M8.5 3v5.2L4.6 14.6A1.6 1.6 0 0 0 6 17h8a1.6 1.6 0 0 0 1.4-2.4L11.5 8.2V3" />
      <path d="M6.3 12h7.4" />
    </svg>
  ),
  link: (
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8.4 11.6a3 3 0 0 0 4.2 0l2.1-2.1a3 3 0 0 0-4.2-4.2l-.9.9" />
      <path d="M11.6 8.4a3 3 0 0 0-4.2 0l-2.1 2.1a3 3 0 0 0 4.2 4.2l.9-.9" />
    </svg>
  ),
};

/** The actions row and the fact rows — everything on the card below the name, what it is,
 *  and its description. Its own component so the condensed dropdown (MapDetails) can open
 *  the same controls once the card itself has scrolled out of reach, rather than a second
 *  copy of the menus with its own bugs. */
export function PlaceCardControls({
  tourId, onTourIdChange, customTours,
  links, tether, tests,
}: PlaceCardControlsProps) {
  const [menu, setMenu] = useState<null | "tour" | "links">(null);

  useEffect(() => {
    if (!menu) return;
    function onDown(e: MouseEvent) {
      const wrap = (e.target as HTMLElement | null)?.closest?.(".map-place-menu-wrap");
      if (!wrap) setMenu(null);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menu]);

  const tourLabel = (id: string) =>
    id.startsWith("custom:")
      ? customTours[parseInt(id.slice(7), 10)]?.title || "Custom tour"
      : "Full walkthrough";

  return (
    // One row of controls for the graph: the order it is read in, where its tests go in
    // that order, what it links to, and following it on the map. It wraps rather than
    // scrolls, because the menus hang below their buttons and a scroller would clip them.
    <div className="map-place-toolbar" role="group" aria-label="Reading controls">
      <div className="map-place-menu-wrap header-tour-selector">
        <button
          type="button"
          className="map-place-pill header-tour-selector-btn"
          onClick={() => setMenu(menu === "tour" ? null : "tour")}
          aria-expanded={menu === "tour"}
          title="Choose a reading order"
        >
          <span className="map-place-pill-icon">{icons.route}</span>
          <span className="header-tour-selector-name">{tourLabel(tourId)}</span>
          {caret}
        </button>
        {menu === "tour" && (
          <div className="header-menu header-menu--selector ambient amb-elevation-2 elevation-2">
            <div className="header-menu-section">
              <div className="header-menu-label">Reading order</div>
              {customTours.map((ct, idx) => (
                <button key={idx} className={`header-menu-item ${tourId === `custom:${idx}` ? "active" : ""}`} onClick={() => { onTourIdChange(`custom:${idx}`); setMenu(null); }}>
                  {ct.title}
                </button>
              ))}
              {/* The graph's own orders are the only ones offered. One that has none still
                  reads in some order, and that one is named here so the menu is never empty. */}
              {customTours.length === 0 && (
                <button className={`header-menu-item ${tourId === "topological" ? "active" : ""}`} onClick={() => { onTourIdChange("topological"); setMenu(null); }}>Full walkthrough</button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Named for where the tests are now, the way the order beside it is: the label
          answers "where are the tests?", and the tooltip says what a click changes. */}
      {tests && (
        <button
          type="button"
          className="map-place-pill map-place-tests"
          onClick={tests.onToggle}
          title={tests.last ? "Read each test beside the code it exercises" : "Read the tests after the code"}
        >
          <span className="map-place-pill-icon">{icons.tests}</span>
          {tests.last ? "Tests last" : "Tests inline"}
        </button>
      )}

      {links.length > 0 && (
        <div className="map-place-menu-wrap">
          <button
            type="button"
            className="map-place-pill"
            onClick={() => setMenu(menu === "links" ? null : "links")}
            aria-expanded={menu === "links"}
          >
            <span className="map-place-pill-icon">{icons.link}</span>
            {links.length} linked graph{links.length === 1 ? "" : "s"}
            {caret}
          </button>
          {menu === "links" && (
            <div className="header-menu ambient amb-elevation-2 elevation-2">
              {links.map((l, i) => (
                <a key={i} className="header-menu-item" href={l.url} rel="noreferrer" onClick={() => setMenu(null)}>{l.label}</a>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Last, at the right end of the row, against the edge the map is on: tethered, it
          runs into that edge and joins the map; untethered, it stands off it. */}
      {tether && (
        <button
          type="button"
          className={`map-place-pill map-place-tether${tether.on ? " map-place-pill--on" : ""}`}
          onClick={tether.onToggle}
          aria-pressed={tether.on}
          title={tether.on ? "Untether the map from the text" : "Tether the map to the text: it moves to whatever you scroll to"}
        >
          <span className="map-place-pill-icon">{icons.tether}</span>
          {tether.on ? "Tethered" : "Tether"}
        </button>
      )}
    </div>
  );
}

export default function MapPlaceCard({ graph, fallbackTitle, nodeCount, editing, onOpenNode, order, ...controls }: Props) {
  const change = graph?.meta.change;
  const fullTitle = graph?.meta.title || fallbackTitle;
  // A pull request's title ends with its reference, which the summary below links: said
  // once there rather than twice.
  const title = change?.pr ? fullTitle.replace(` (${change.pr.repo}#${change.pr.number})`, "") : fullTitle;
  const description = graph?.meta.description ?? "";
  // Rebuilt only when the order changes (another tour, tests moved), not on every render.
  const changes = useMemo(() => (graph ? changeRows(graph, order ?? []) : []), [graph, order]);
  const groupCount = graph
    ? Object.values(graph.nodes).filter((n) => n.isGroup && n.members.length > 0).length
    : 0;

  // Facts about the graph, as rows with a leading icon. Which ones exist depends on the
  // graph: a graph with no groups has no detail levels to step through, one on this
  // device has no expiry, most have no outbound links.
  const stats = [
    `${nodeCount} node${nodeCount === 1 ? "" : "s"}`,
    groupCount > 0 ? `${groupCount} region${groupCount === 1 ? "" : "s"}` : null,
  ].filter(Boolean).join(" · ");

  return (
    <div className={`map-place-card${editing ? " map-place-card--editing" : ""}`}>
      <div className="map-place-head">
        <h2 className="map-details-title">{title}</h2>
      </div>

      {change ? (
        <ChangeSummary change={change} onOpenNode={onOpenNode} changes={changes} />
      ) : (
        <p className="map-place-subtitle">
          {stats && <span className="map-place-stats">{stats}</span>}
        </p>
      )}

      {/* For a change, the description is how to read the graph rather than what it is
          about — the summary above says that — so it folds away. */}
      {!editing && description && change && (
        <details className="map-place-about">
          <summary>How to read this graph</summary>
          <div className="map-place-desc">
            <Markdown>{description}</Markdown>
          </div>
        </details>
      )}

      {!editing && description && !change && (
        <div className="map-place-desc">
          <Markdown
            components={{
              // eslint-disable-next-line @typescript-eslint/no-unused-vars
              a({ node, ...rest }) {
                return <a target="_blank" rel="noopener noreferrer" {...rest} />;
              },
            }}
          >
            {description}
          </Markdown>
        </div>
      )}

      {!editing && <PlaceCardControls {...controls} />}
    </div>
  );
}
