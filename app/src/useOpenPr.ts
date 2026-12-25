// Opening a pull request, from the search box or the drawer: the local server fetches and
// analyses it and saves it to its library, and it joins the graphs in memory.
import { useCallback, type Dispatch, type SetStateAction } from "react";
import { api, ApiError } from "./api";
import { dropDetail } from "./graphDetail";
import { localMapEntry, type MapEntry } from "./mapData";
import { saveLocalGraph } from "./storage";

/** One line under the search box: a pull request being analysed, or what went wrong. */
export interface Status { text: string; error?: boolean }

/** `onOpened` puts the graph on the map and goes to it. It has to be stable, or what this
 *  returns is not. */
export function useOpenPr(setStatus: Dispatch<SetStateAction<Status | null>>, onOpened: (entry: MapEntry) => void) {
  return useCallback(async (ref: { repo: string; number: number }) => {
    const label = `${ref.repo}#${ref.number}`;
    const analysing: Status = { text: `Analysing ${label}…` };
    setStatus(analysing);
    try {
      const g = await api<{ id: string; title: string; yaml: string }>("/api/prs/graph", {
        method: "POST",
        body: { repo: ref.repo, number: ref.number },
      });
      saveLocalGraph(g.id, g.title, g.yaml);
      const entry = localMapEntry(g.id);
      if (!entry) throw new Error("the graph could not be read back");
      // Reopened after new commits: the old geometry and node index are stale.
      dropDetail(g.id);
      // Only its own line: another may have been asked for since, and still be running.
      setStatus((cur) => (cur === analysing ? null : cur));
      onOpened(entry);
    } catch (e) {
      const text = e instanceof ApiError && e.code === "logged-out"
        ? "gh is not logged in: run `gh auth login`, then try again."
        : `${label}: ${e instanceof Error ? e.message : String(e)}`;
      setStatus({ text, error: true });
    }
  }, [setStatus, onOpened]);
}
