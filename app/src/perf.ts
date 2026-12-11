// What this device can afford to draw.
//
// The map is a live SVG scene — hundreds of paths under a camera that moves every frame —
// and the same scene that glides on a laptop crawls on a five-year-old phone. Rather than
// draw the cheap version everywhere, the app picks a TIER once at startup and can drop to
// the cheaper one later if the frames say it guessed wrong.
//
// Two rules hold everything here together:
//
//   1. A tier changes what the app DRAWS, never what it CAN DO. Everything reachable in
//      "full" is reachable in "lite": the same nodes, the same labels, the same panels,
//      the same gestures. What goes is ornament with a per-frame cost — blurs, shadows,
//      opacity tweens, the second grid pitch — and per-frame work whose result the reader
//      cannot see mid-gesture anyway. Nothing here may gate a feature, hide content, or
//      change a result. e2e tests pass in both tiers, which is the check that keeps this
//      honest.
//   2. It degrades toward "lite". A device that stutters is measured and dropped; a
//      device that recovers is NOT promoted back mid-session, because the promotion would
//      itself be visible as a jump in how the map looks.

export type PerfTier = "full" | "lite";

/** A deliberate choice, for the reader who wants the cheap map on a capable device (or
 *  the rich one on a phone that can just about hold it). Survives reloads; "auto" hands
 *  the decision back to the heuristics below. */
const OVERRIDE_KEY = "detangled:perf-tier";

function readOverride(): PerfTier | "auto" {
  // A URL parameter beats storage, and is how the e2e suite exercises both tiers.
  try {
    const q = new URLSearchParams(window.location.search).get("perf");
    if (q === "lite" || q === "full" || q === "auto") return q;
  } catch { /* no URL to read (SSR, a sandbox) — fall through to storage */ }
  try {
    const v = localStorage.getItem(OVERRIDE_KEY);
    if (v === "lite" || v === "full") return v;
  } catch { /* a blocked store is not a reason to fail */ }
  return "auto";
}

export function setPerfOverride(v: PerfTier | "auto"): void {
  try {
    if (v === "auto") localStorage.removeItem(OVERRIDE_KEY);
    else localStorage.setItem(OVERRIDE_KEY, v);
  } catch { /* ignore */ }
  overridden = v !== "auto";
  applyTier(v === "auto" ? detect() : v);
}

interface NavigatorWithHints extends Navigator {
  /** Chromium-only, and quantised to 0.25/0.5/1/2/4/8 — the single most useful signal
   *  there is about a phone, since RAM tracks device class far better than core count. */
  deviceMemory?: number;
  connection?: { saveData?: boolean; effectiveType?: string };
}

function media(query: string): boolean {
  try {
    return window.matchMedia(query).matches;
  } catch {
    return false;
  }
}

/** True on a device whose primary input is a finger. Used to qualify the core-count
 *  signal: four cores is a phone-class number and a perfectly ordinary desktop one, and
 *  only the first of those needs the cheap map. */
function touchPrimary(): boolean {
  return media("(pointer: coarse)") && !media("(hover: hover)");
}

/** Whether this visit asked for the frame-time meter (`?perf-hud=1`). Lives here rather
 *  than in PerfHud.tsx so that asking the question doesn't drag the meter — and its
 *  stylesheet — into the opening bundle for everyone who didn't ask. */
export function perfHudRequested(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("perf-hud") === "1";
  } catch {
    return false;
  }
}

/** What the guess was made from, for the HUD to show. Rebuilt on demand — nothing reads
 *  this on a hot path. */
export function perfSignals(): { label: string; value: string }[] {
  const nav = (typeof navigator === "undefined" ? {} : navigator) as NavigatorWithHints;
  return [
    { label: "memory", value: nav.deviceMemory === undefined ? "unknown" : `${nav.deviceMemory} GB` },
    { label: "cores", value: nav.hardwareConcurrency ? String(nav.hardwareConcurrency) : "unknown" },
    { label: "input", value: touchPrimary() ? "touch" : "pointer" },
    { label: "save-data", value: nav.connection?.saveData ? "on" : "off" },
    { label: "network", value: nav.connection?.effectiveType ?? "unknown" },
    { label: "reduced-motion", value: media("(prefers-reduced-motion: reduce)") ? "yes" : "no" },
    { label: "chosen by", value: overridden ? "override" : "device hints / frames" },
  ];
}

function detect(): PerfTier {
  if (typeof window === "undefined" || typeof navigator === "undefined") return "full";
  const nav = navigator as NavigatorWithHints;

  // Data Saver is an explicit "spend less on my behalf" from the reader. It is about
  // bytes rather than frames, but nobody who has turned it on wants the expensive map.
  if (nav.connection?.saveData) return "lite";

  // 4GB or less of RAM is where the blurs and per-frame relayouts stop fitting. Chromium
  // caps the reported value at 8, so this never misfires on a workstation.
  const mem = nav.deviceMemory;
  if (typeof mem === "number" && mem > 0 && mem <= 4) return "lite";

  // No memory hint (Safari, Firefox): fall back to cores, but only on a phone or tablet,
  // where a low count really does mean a slow device.
  const cores = nav.hardwareConcurrency;
  if (mem === undefined && typeof cores === "number" && cores > 0 && cores <= 4 && touchPrimary()) return "lite";

  return "full";
}

let tier: PerfTier = "full";
/** Whether the tier was CHOSEN rather than guessed. Cached at startup because the
 *  watchdog consults it once per camera frame, and re-parsing the query string sixty
 *  times a second to answer a question whose answer cannot change would be its own small
 *  version of the problem this file exists to solve. */
let overridden = false;
const listeners = new Set<(t: PerfTier) => void>();

function applyTier(next: PerfTier): void {
  if (next === tier) return;
  tier = next;
  try {
    document.documentElement.classList.toggle("perf-lite", next === "lite");
  } catch { /* no document — nothing to mark */ }
  for (const fn of listeners) fn(next);
}

/** Called once from the entry point, before the first render, so the very first paint is
 *  already the right one — a map that draws itself rich and then strips down a frame
 *  later is worse than either tier on its own. */
export function initPerfTier(): PerfTier {
  const override = readOverride();
  overridden = override !== "auto";
  const chosen = override === "auto" ? detect() : override;
  // applyTier no-ops when the value is unchanged, and `tier` starts at "full" — so set
  // the class unconditionally here and let it dedupe every later call.
  tier = chosen === "full" ? "lite" : "full";
  applyTier(chosen);
  return chosen;
}

export function perfTier(): PerfTier {
  return tier;
}

/** The predicate nearly every caller wants. Cheap enough to read inside a render. */
export function isLite(): boolean {
  return tier === "lite";
}

/** How far into the map's node reveal a graph's interior starts being drawn at all.
 *
 *  A graph's nodes, labels and edges fade up across a band of zoom, and at the bottom of
 *  that band the whole interior — every disc, every glyph, every ribbon — is drawn at an
 *  opacity of a percent or two. On the cheap tier the band starts later: at 15% of the
 *  reveal an edge paints at 5% alpha over a wash, which is not something anyone can see,
 *  and the alternative is rasterising several hundred paths for it. Read by MapBlob and
 *  MapLabels together, so the interior and its names always arrive on the same frame. */
export function nodeInteriorFrom(): number {
  return tier === "lite" ? 0.15 : 0.001;
}

// ---------------------------------------------------------------------------
// The watchdog.
//
// Device hints are a guess, and they are wrong in both directions: a phone with 8GB and a
// weak GPU, a laptop throttled to nothing on battery, a browser with twenty other tabs
// competing for the same main thread. So the app also MEASURES, using the only frames
// that matter — the ones drawn while the camera is actually moving. Nothing samples while
// the map sits still, because a still map dropping frames costs the reader nothing and a
// permanent rAF loop is itself a battery cost on the devices this exists to help.
// ---------------------------------------------------------------------------

/** Above this a frame is late enough for the motion to read as a stutter rather than as
 *  travel — about two missed frames at 60Hz. */
const SLOW_FRAME_MS = 34;
/** How many of the last WINDOW frames have to be late before the tier drops. Kept well
 *  above half: an occasional long frame is a GC pause or a detail landing, not a slow
 *  device, and the tier change is visible so it must not fire on noise. */
const WINDOW = 45;
const SLOW_SHARE = 0.5;
/** Frames this far apart weren't consecutive — the gesture paused, or the tab went to the
 *  background. Neither says anything about how fast the device is. */
const GAP_MS = 250;

let samples = 0;
let slow = 0;
let lastFrame = 0;

/** Called once per rendered camera frame, from wherever the camera actually writes a new
 *  transform. Costs two numbers and a comparison. */
export function noteCameraFrame(now: number): void {
  if (tier === "lite" || overridden) return;
  const prev = lastFrame;
  lastFrame = now;
  if (prev === 0) return;
  const dt = now - prev;
  if (dt > GAP_MS) { samples = 0; slow = 0; return; }
  samples++;
  if (dt > SLOW_FRAME_MS) slow++;
  if (samples < WINDOW) return;
  if (slow / samples >= SLOW_SHARE) applyTier("lite");
  samples = 0;
  slow = 0;
}
