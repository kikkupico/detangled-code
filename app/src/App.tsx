import { useState, useEffect, useCallback, useRef, lazy, Suspense } from "react";
import MapView from "./MapView";
import { perfHudRequested } from "./perf";
import { touchLocalGraphOpened } from "./storage";

/** The frame-time meter, which nobody but somebody measuring should ever download. */
const PerfHud = lazy(() => import("./PerfHud"));

/** The one place: the map of every graph on this device. `#g/<graph>[/<node>]` points it
 *  at a graph or a node in it. `#saved/<graph>`, the explorer's old address, still lands
 *  on that graph. */
function parseRoute(hash: string): { mapEntryId?: string; mapNodeId?: string | null } {
  if (hash.startsWith("#saved/")) {
    const id = decodeURIComponent(hash.slice(7).split("?")[0]);
    return id ? { mapEntryId: id, mapNodeId: null } : {};
  }
  if (hash.startsWith("#g/")) {
    const parts = hash.slice(3).split("?")[0].split("/");
    const mapEntryId = decodeURIComponent(parts[0] ?? "");
    if (!mapEntryId) return {};
    const mapNodeId = parts.length > 1 && parts[1] ? decodeURIComponent(parts.slice(1).join("/")) : null;
    return { mapEntryId, mapNodeId };
  }
  return {};
}

const currentRoute = () => parseRoute(window.location.hash);

export default function App() {
  const [route, setRoute] = useState(currentRoute);
  const syncRoute = useCallback(() => setRoute(currentRoute()), []);

  useEffect(() => {
    window.addEventListener("popstate", syncRoute);
    return () => window.removeEventListener("popstate", syncRoute);
  }, [syncRoute]);

  // An old explorer link: say it the map's way, so a reload or a copied URL agrees.
  useEffect(() => {
    if (window.location.hash.startsWith("#saved/") || window.location.pathname !== "/map") {
      const r = currentRoute();
      const path = r.mapEntryId ? `/map#g/${encodeURIComponent(r.mapEntryId)}` : "/map";
      window.history.replaceState(null, "", path);
    }
  }, []);

  const [showPerfHud] = useState(perfHudRequested);
  // The graph last selected, so moving between its nodes doesn't rewrite the index.
  const lastOpened = useRef<string | null>(null);

  return (
    <div className="amb-light-t amb-light-top">
      <MapView
        initialSelection={route.mapEntryId ? { entryId: route.mapEntryId, nodeId: route.mapNodeId ?? null } : null}
        // Written straight to the address bar rather than re-parsed: re-parsing the route
        // would hand the map back the selection it just reported.
        onSelectionChange={(sel, push) => {
          const path = sel
            ? `/map#g/${encodeURIComponent(sel.entryId)}${sel.nodeId ? `/${encodeURIComponent(sel.nodeId)}` : ""}`
            : "/map";
          // Opening a graph is what "Recent" in the search box sorts by.
          if (sel && sel.entryId !== lastOpened.current) {
            lastOpened.current = sel.entryId;
            touchLocalGraphOpened(sel.entryId);
          }
          if (path === window.location.pathname + window.location.search + window.location.hash) return;
          if (push) window.history.pushState(null, "", path);
          else window.history.replaceState(null, "", path);
        }}
      />

      {showPerfHud && (
        <Suspense fallback={null}>
          <PerfHud />
        </Suspense>
      )}
    </div>
  );
}
