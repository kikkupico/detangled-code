import type { Graph } from "../types";
import type { LayoutResult } from "../layoutDAG";

export interface LayoutAlgorithm<Opts> {
  name: string;
  defaults: Opts;
  schema: OptsSchema<Opts>;          // describes controls for the dev panel
  layout(graph: Graph, opts: Opts): LayoutResult;
  supportsGroups?: boolean;          // true once compound layout is implemented
  /**
   * True when `layout()` expects the FULL graph and handles multi-component
   * splitting/packing itself (e.g. "lattice", which bakes a global rotation
   * around the packed canvas's own center — rotation doesn't commute with
   * the generic per-component split-then-pack pipeline, so it can't be
   * composed from outside). Callers must call `layout(graph, opts)` directly
   * instead of the usual splitIntoComponents + packLayouts wrapper.
   */
  packsOwnComponents?: boolean;
}

export type OptsSchema<Opts> = { [K in keyof Opts]: Control };

export type Control =
  | { kind: 'number';  min: number; max: number; step?: number; label?: string }
  | { kind: 'select';  options: readonly string[]; label?: string }
  | { kind: 'boolean'; label?: string };
