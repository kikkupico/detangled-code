import { useState, useEffect, useCallback, useMemo, lazy, Suspense } from "react";
import MapView from "./MapView";
import { perfHudRequested } from "./perf";

/** The frame-time meter, which nobody but somebody measuring should ever download. */
const PerfHud = lazy(() => import("./PerfHud"));

/** The one place: the map of every graph on this device. `#g/<graph>[/<node>]` points it
 *  at a graph or a node in it. `#saved/<graph>`, the explorer's old address, still lands
 *  on that graph. */
interface Route { mapEntryId?: string; mapNodeId?: string | null }

function parseRoute(hash: string): Route {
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

/** A hash that can't be decoded (a link cut short in a `%` escape) names nothing. */
function currentRoute(): Route {
  try {
    return parseRoute(window.location.hash);
  } catch {
    return {};
  }
}

export default function App() {
  // `visit` counts the arrivals: Back can return to a route the map was already sent to
  // once, and that is a new place to go, not the same one still standing.
  const [route, setRoute] = useState(() => ({ ...currentRoute(), visit: 0 }));
  const syncRoute = useCallback(() => setRoute((r) => ({ ...currentRoute(), visit: r.visit + 1 })), []);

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

  const initialSelection = useMemo(
    () => (route.mapEntryId ? { entryId: route.mapEntryId, nodeId: route.mapNodeId ?? null } : null),
    [route],
  );

  const [showPerfHud] = useState(perfHudRequested);

  return (
    <div className="amb-light-t amb-light-top">
      <MapView
        initialSelection={initialSelection}
        visit={route.visit}
        // Written straight to the address bar rather than re-parsed: re-parsing the route
        // would hand the map back the selection it just reported.
        onSelectionChange={(sel, push) => {
          const path = sel
            ? `/map#g/${encodeURIComponent(sel.entryId)}${sel.nodeId ? `/${encodeURIComponent(sel.nodeId)}` : ""}`
            : "/map";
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
