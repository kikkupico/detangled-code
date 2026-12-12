// Taking a graph off the map and out of the CLI's library, from the drawer, with a way
// back. The CLI keeps what it took out for as long as it runs (packages/detangled/src/
// api.ts), so undoing puts the same graph back in the same place.
import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import { api } from "./api";
import { dropDetail } from "./graphDetail";
import type { MapEntry } from "./mapData";
import { putBackLocalGraph, takeLocalGraph } from "./storage";

/** What the drawer says about the last removal: what went, or what stopped it. */
export interface RemovalNote { text: string; undo?: () => void }

export function useRemoval({ entries, setEntries, onRemoved }: {
  entries: MapEntry[];
  setEntries: Dispatch<SetStateAction<MapEntry[]>>;
  /** The graph has left the map: whatever was pointed at it has to let go. */
  onRemoved: (id: string) => void;
}) {
  const [note, setNote] = useState<RemovalNote | null>(null);
  const clearNote = useCallback(() => setNote(null), []);

  const remove = useCallback(async (id: string) => {
    const entry = entries.find((e) => e.id === id);
    if (!entry) return;
    const failed = (what: string) => (e: unknown) =>
      setNote({ text: `“${entry.title}” could not be ${what}: ${e instanceof Error ? e.message : String(e)}` });
    try {
      await api("/api/local/remove", { method: "POST", body: { id } });
    } catch (e) {
      failed("removed")(e);
      return;
    }
    const taken = takeLocalGraph(id);
    dropDetail(id);
    setEntries((prev) => prev.filter((e) => e.id !== id));
    onRemoved(id);
    const undo = () => {
      setNote(null);
      api("/api/local/restore", { method: "POST", body: { id } }).then(() => {
        if (taken) putBackLocalGraph(taken);
        setEntries((prev) => (prev.some((e) => e.id === id) ? prev : [...prev, entry]));
      }, failed("put back"));
    };
    setNote({ text: `Removed “${entry.title}”.`, undo });
  }, [entries, setEntries, onRemoved]);

  return { note, clearNote, remove };
}
