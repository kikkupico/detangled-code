// The map's search box and its results list — a place-search, in the Google Maps sense:
// you type, and what drops down is the actual places you could go, graphs and nodes
// together, grouped by where they live. Picking one flies the camera there.
//
// A node can match by its name or by anything written in it, and a row found by its prose
// carries the sentence it was found in. MapView does the matching and the ordering — the
// graph being read comes first — and hands the blocks down ready to draw.
//
// The box itself keeps its old job of dimming non-matching terrain (MapView owns that);
// this component owns only the typing and the list.
import { useEffect, useMemo, useRef, useState } from "react";
import { SOURCE_LABEL } from "./mapGeometry";
import type { MapEntrySource } from "./mapData";
import "./MapSearch.css";

export interface GraphHit {
  kind: "graph";
  entryId: string;
  nodeId: null;
  title: string;
  source: MapEntrySource;
}

export interface NodeHit {
  kind: "node";
  entryId: string;
  nodeId: string;
  title: string;
  emoji: string;
  /** Set when the query was found in the node's prose rather than its title — the words
   *  around the match, so a row whose title says nothing about what you typed still
   *  explains itself. */
  snippet?: string;
}

/** A pull request named in the box (a GitHub URL or owner/name#123): picking it asks the
 *  local server to fetch and analyse it. Only offered when `detangled` serves the page. */
export interface PrHit {
  kind: "pr";
  entryId: string;
  nodeId: null;
  title: string;
  repo: string;
  number: number;
}

export type SearchHit = GraphHit | NodeHit | PrHit;

/** One labelled block of the list: the graphs themselves, then one block per graph whose
 *  nodes matched. Built by MapView, which is the only place that can see both the entry
 *  list and the node index. */
export interface SearchSection {
  key: string;
  label: string;
  hits: SearchHit[];
}

interface Props {
  query: string;
  onQuery: (q: string) => void;
  /** null when there's nothing typed — the list stays closed rather than showing an
   *  empty shell. */
  sections: SearchSection[] | null;
  /** Node titles are still arriving for at least one graph, so an empty list here means
   *  "still looking", not "nothing matched". */
  indexing: boolean;
  onPick: (hit: SearchHit) => void;
  /** The reader has reached for the box — the cue MapView uses to start indexing node
   *  titles, which is work worth doing exactly once and only if search is used at all. */
  onEngage: () => void;
  placeholder?: string;
  /** Opens the library drawer. Lives inside the box's left end, the way a map's does —
   *  the box is the one piece of chrome that is always in the same place, so it is the
   *  right handle to hang the way in on. */
  onMenu?: () => void;
  /** Starts a new graph. Lives inside the box's RIGHT end on a phone, the way the library
   *  lives inside its left — the box is the one piece of chrome that is always in the
   *  same place, so both of the things you can do to the map as a whole hang off it. It
   *  used to be a floating button sitting directly on top of the zoom stack, wearing the
   *  same plus glyph as the zoom-in button an inch below it, which is two different
   *  actions asking to be told apart by nothing but their position. */
}

export default function MapSearch({ query, onQuery, sections, indexing, onPick, onEngage, placeholder = "Search graphs and nodes", onMenu }: Props) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // The list navigates as one run of rows; the section headers it's drawn in are labels,
  // not stops.
  const flat = useMemo(() => (sections ?? []).flatMap((s) => s.hits), [sections]);

  // A new query is a new list, so the highlight goes back to the top rather than staying
  // on whatever ordinal the reader had reached in the previous one.
  useEffect(() => { setActive(0); }, [query]);

  // Clicking anywhere else closes the list. Pointerdown rather than click so it lands
  // before the map's own pointer handling decides what was picked.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const pick = (hit: SearchHit) => {
    setOpen(false);
    inputRef.current?.blur();
    onPick(hit);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (open) setOpen(false);
      else onQuery("");
      return;
    }
    if (!open || flat.length === 0) {
      if (e.key === "ArrowDown") setOpen(true);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i + 1) % flat.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i - 1 + flat.length) % flat.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(flat[Math.min(active, flat.length - 1)]);
    }
  };

  const listOpen = open && sections !== null;
  let ordinal = -1;

  return (
    <div className="map-search-wrap" ref={wrapRef}>
      <div className="map-search ambient amb-elevation-1 elevation-1">
        {onMenu && (
          <button
            type="button"
            className="map-search-menu-btn"
            onClick={onMenu}
            title="Your library"
            aria-label="Open your library"
          >
            <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <line x1="3" y1="6" x2="17" y2="6" />
              <line x1="3" y1="10" x2="17" y2="10" />
              <line x1="3" y1="14" x2="17" y2="14" />
            </svg>
          </button>
        )}
        <svg className="map-search-icon" viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="9" cy="9" r="5" />
          <line x1="13" y1="13" x2="17" y2="17" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          placeholder={placeholder}
          value={query}
          onChange={(e) => { onQuery(e.target.value); setOpen(true); }}
          onFocus={() => { onEngage(); setOpen(true); }}
          onKeyDown={onKeyDown}
          aria-label="Search graphs"
          role="combobox"
          aria-expanded={listOpen}
          aria-controls="map-search-results"
          aria-autocomplete="list"
        />
        {query && (
          <button
            className="map-search-clear"
            onClick={() => { onQuery(""); setOpen(false); inputRef.current?.focus(); }}
            aria-label="Clear search"
          >
            {"×"}
          </button>
        )}
      </div>

      {listOpen && (
        <div className="map-search-results ambient amb-elevation-3 elevation-3" id="map-search-results" role="listbox">
          {sections.map((section) => (
            <div className="map-search-section" key={section.key}>
              <div className="map-search-section-label">{section.label}</div>
              {section.hits.map((hit) => {
                ordinal++;
                const i = ordinal;
                return (
                  <button
                    key={`${hit.entryId}:${hit.nodeId ?? ""}`}
                    className={`map-search-hit${i === active ? " map-search-hit--active" : ""}`}
                    role="option"
                    aria-selected={i === active}
                    onMouseEnter={() => setActive(i)}
                    // Mousedown, not click: the input's blur would otherwise tear the row
                    // out from under the press.
                    onMouseDown={(e) => { e.preventDefault(); pick(hit); }}
                  >
                    <span className="map-search-hit-icon" aria-hidden>
                      {hit.kind === "node" ? hit.emoji || "•" : hit.kind === "pr" ? "⇡" : "◈"}
                    </span>
                    <span className="map-search-hit-text">
                      <span className="map-search-hit-title">{hit.title}</span>
                      {hit.kind === "node" && hit.snippet && (
                        <span className="map-search-hit-snippet">{hit.snippet}</span>
                      )}
                    </span>
                    {hit.kind === "graph" && (
                      <span className="map-search-hit-meta">{SOURCE_LABEL[hit.source]}</span>
                    )}
                    {hit.kind === "pr" && <span className="map-search-hit-meta">GitHub</span>}
                  </button>
                );
              })}
            </div>
          ))}
          {flat.length === 0 && (
            <div className="map-search-note">{indexing ? "Looking…" : "Nothing matches."}</div>
          )}
          {flat.length > 0 && indexing && (
            <div className="map-search-note">Still reading the rest of the map…</div>
          )}
        </div>
      )}
    </div>
  );
}
