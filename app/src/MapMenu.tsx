// The map's drawer, opened from the button inside the search box.
//
// A map with a hundred places on it still needs a list of them, and the terrain is a bad
// index: you cannot scan a blob field alphabetically. So this is the library as a list —
// every graph the map knows about, grouped by where it came from.
//
// It reads the map's OWN entries rather than storage, which is what keeps it honest: a
// row is here exactly when there is a blob for it to fly to, so picking one can never
// point the camera at nothing.
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { SOURCE_LABEL, SOURCE_TINT } from "./mapGeometry";
import { byOpened, type MapEntry, type MapEntrySource } from "./mapData";
import type { RemovalNote } from "./useRemoval";
import "./MapMenu.css";
import "./wordmark.css";

const SOURCE_ORDER: MapEntrySource[] = ["device"];

interface Props {
  open: boolean;
  onClose: () => void;
  /** Set when `detangled` serves the page: the drawer then lists the user's pull requests
   *  (through their gh login), and picking one opens it on the map. */
  onOpenPr?: (ref: { repo: string; number: number }) => void;
  entries: MapEntry[];
  /** When each graph was last opened on this page (MapView). */
  openedAt: Record<string, number>;
  /** Which graph the panel is on, so its row reads as the current one. */
  activeEntryId?: string | null;
  onPick: (entryId: string) => void;
  /** Takes a graph out of the library. Set when `detangled` serves the page: the website's
   *  demo has no library to take one out of. */
  onRemove?: (entryId: string) => void;
  /** What came of the last removal, with the way back. Said in here because the drawer
   *  covers the line under the search box. */
  note?: RemovalNote | null;
}

interface Pr { repo: string; number: number; title: string; isDraft?: boolean }
type Gh = { state: "ok"; login: string } | { state: "missing" } | { state: "logged-out" } | { state: "failed"; error?: string };
const PR_LISTS = [
  { id: "review", label: "Waiting for your review" },
  { id: "mine", label: "Your pull requests" },
] as const;

// The user's own pull requests, fetched the first time the drawer opens.
function PullRequestLists({ open, onOpenPr }: { open: boolean; onOpenPr: (ref: { repo: string; number: number }) => void }) {
  const [gh, setGh] = useState<Gh | null>(null);
  const [lists, setLists] = useState<Record<string, Pr[] | string>>({});
  const asked = useRef(false);

  useEffect(() => {
    if (!open || asked.current) return;
    asked.current = true;
    api<Gh>("/api/prs/status").then((s) => {
      setGh(s);
      if (s.state !== "ok") return;
      for (const l of PR_LISTS) {
        api<{ prs: Pr[] }>(`/api/prs?list=${l.id}`).then(
          (r) => setLists((x) => ({ ...x, [l.id]: r.prs })),
          (e: unknown) => setLists((x) => ({ ...x, [l.id]: e instanceof Error ? e.message : String(e) })),
        );
      }
    }, (e: unknown) => setGh({ state: "failed", error: e instanceof Error ? e.message : undefined }));
  }, [open]);

  if (!gh) return null;
  if (gh.state === "failed") {
    return <p className="map-menu-empty">Your pull requests could not be listed{gh.error ? `: ${gh.error}` : "."}</p>;
  }
  if (gh.state !== "ok") {
    return (
      <p className="map-menu-empty">
        {gh.state === "missing"
          ? <>Install the GitHub CLI (<code>gh</code>) and run <code>gh auth login</code> to list your pull requests here.</>
          : <>Run <code>gh auth login</code> in a terminal to list your pull requests here.</>}
        {" "}Any pull request URL pasted into the search box opens either way.
      </p>
    );
  }
  return (
    <>
      {PR_LISTS.map((l) => {
        const rows = lists[l.id];
        return (
          <section className="map-menu-section" key={l.id}>
            <h3 className="map-menu-section-label">{l.label}</h3>
            {rows === undefined && <p className="map-menu-empty">Loading…</p>}
            {typeof rows === "string" && <p className="map-menu-empty">{rows}</p>}
            {Array.isArray(rows) && rows.length === 0 && <p className="map-menu-empty">None.</p>}
            {Array.isArray(rows) && rows.map((p) => (
              <button
                key={`${p.repo}#${p.number}`}
                className="map-menu-item map-menu-item--pr"
                onClick={() => onOpenPr({ repo: p.repo, number: p.number })}
                title={`${p.title} (${p.repo}#${p.number})`}
              >
                <span className="map-menu-item-text">{p.title}</span>
                <span className="map-menu-item-count">{p.repo.split("/")[1]}#{p.number}</span>
              </button>
            ))}
          </section>
        );
      })}
    </>
  );
}

export default function MapMenu({
  open, onClose, onOpenPr, entries, openedAt, activeEntryId, onPick, onRemove, note,
}: Props) {
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Most recently opened first inside each group — the same order the search box's
  // suggestions use, so the two lists agree about what "your graphs" looks like.
  const groups = useMemo(() => {
    const by = new Map<MapEntrySource, MapEntry[]>();
    for (const e of entries) {
      const list = by.get(e.source);
      if (list) list.push(e); else by.set(e.source, [e]);
    }
    return SOURCE_ORDER
      .filter((s) => by.has(s))
      .map((s) => ({
        source: s,
        entries: (by.get(s) ?? []).slice().sort(byOpened(openedAt)),
      }));
  }, [entries, openedAt]);

  return (
    <>
      {open && <div className="map-menu-scrim" onClick={onClose} aria-hidden="true" />}
      <aside
        ref={panelRef}
        className={`map-menu ambient amb-elevation-3 elevation-3${open ? " map-menu--open" : ""}`}
        aria-label="Your library"
        aria-hidden={!open}
        inert={!open ? true : undefined}
      >
        <div className="map-menu-head">
          <a href="/" className="map-menu-brand" aria-label="All graphs">
            <span className="wordmark map-menu-wordmark"><span className="wordmark-dot wordmark-d">d</span>et<span className="wordmark-dot wordmark-a">a</span>n<span className="wordmark-dot wordmark-g">g</span>led</span>
          </a>
          <button type="button" className="map-menu-close" onClick={onClose} title="Close" aria-label="Close the library">
            <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M5 5 L15 15 M15 5 L5 15" />
            </svg>
          </button>
        </div>

        <nav className="map-menu-scroll">
          {groups.length === 0 && <p className="map-menu-empty">Nothing on the map yet.</p>}
          {groups.map(({ source, entries: rows }) => (
            <section className="map-menu-section" key={source}>
              <h3 className="map-menu-section-label">
                <span className="map-menu-swatch" style={{ background: SOURCE_TINT[source] }} aria-hidden="true" />
                {SOURCE_LABEL[source]}
              </h3>
              {rows.map((e) => (
                <div className="map-menu-row" key={e.id}>
                  <button
                    className={`map-menu-item${e.id === activeEntryId ? " map-menu-item--active" : ""}`}
                    onClick={() => onPick(e.id)}
                    title={e.title}
                  >
                    <span className="map-menu-item-text">{e.title}</span>
                    <span className="map-menu-item-count">{e.nodeCount}</span>
                  </button>
                  {onRemove && (
                    <button
                      type="button"
                      className="map-menu-remove"
                      onClick={() => onRemove(e.id)}
                      title="Remove from your library"
                      aria-label={`Remove ${e.title} from your library`}
                    >
                      <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <path d="M5 5 L15 15 M15 5 L5 15" />
                      </svg>
                    </button>
                  )}
                </div>
              ))}
            </section>
          ))}
          {onOpenPr && <PullRequestLists open={open} onOpenPr={onOpenPr} />}
          {import.meta.env.MODE === "site" && (
            <p className="map-menu-empty">
              A demo: these pull requests were analysed ahead of time. To open your own, or any
              PR by its URL, run <code>npx detangled app</code>.
            </p>
          )}
        </nav>
        <div className="map-menu-note" role="status">
          {note && (
            <>
              <span className="map-menu-note-text">{note.text}</span>
              {note.undo && <button type="button" className="map-menu-undo" onClick={note.undo}>Undo</button>}
            </>
          )}
        </div>
      </aside>
    </>
  );
}
