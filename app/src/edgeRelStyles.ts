import type { EdgeRel } from "./types";

// How each kind of edge reads. The pane names an edge by its strongest kind; the map draws
// the weak ones, which say a change refers to another without depending on what it does,
// fainter than the rest so the calls stand out.
export const REL_STYLES: Record<EdgeRel, { color: string; label: string; weak?: boolean }> = {
  tests: { color: "hsl(150 52% 38%)", label: "tests" },
  extends: { color: "hsl(280 48% 52%)", label: "extends" },
  calls: { color: "hsl(205 72% 44%)", label: "calls" },
  uses: { color: "hsl(205 40% 46%)", label: "uses" },
  "uses-type": { color: "hsl(190 30% 44%)", label: "uses type", weak: true },
  imports: { color: "hsl(40 10% 46%)", label: "imports", weak: true },
  "re-exports": { color: "hsl(40 10% 46%)", label: "re-exports", weak: true },
  names: { color: "hsl(40 10% 46%)", label: "names", weak: true },
};
