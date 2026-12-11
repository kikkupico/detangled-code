// The map's camera: where it is, how it gets moved, and every gesture that moves it.
//
// Pulled out of MapView.tsx for two reasons. The obvious one is size. The load-bearing
// one is that every callback here is STABLE — it reads the live transform out of a ref
// rather than closing over it — and that is what makes an animated camera possible at
// all. A tween writes the transform sixty times a second; when a handler closes over the
// transform, each of those writes gives every callback downstream a new identity, and any
// effect that depends on one is torn down and rebuilt on every frame of the tween.
import { useCallback, useEffect, useRef, useState } from "react";
import { clamp, MAX_SCALE, MIN_SCALE, type Transform } from "./mapGeometry";
import { noteCameraFrame } from "./perf";

/** What the view wants to know about, so the camera doesn't have to know what any of it
 *  means. Held in a ref inside the hook, so the handlers stay stable across renders. */
export interface CameraCallbacks {
  /** A press and release that never became a drag: a click on the terrain. */
  onTap: (clientX: number, clientY: number) => void;
  /** The reader has taken hold of the map. Anything driving itself, such as a
   *  fly-to, should stand down. */
  onGrab: () => void;
  /** Pointer moved with no button down. */
  onHover: (clientX: number, clientY: number) => void;
}

/** How long a flight takes, before the extra a long hop earns. Tuned against
 *  GraphView's own animateTo, which reads at 700ms for a move within one graph; the map
 *  is doing the same job at a bigger scale. */
const FLIGHT_MS = 560;
const FLIGHT_MS_MAX = 1000;

/** Below this the flight is not worth its own duration — the camera is already
 *  essentially there, and a 560ms crawl across four pixels reads as lag, not as motion. */
const NEGLIGIBLE_PX = 1.5;
const NEGLIGIBLE_SCALE_RATIO = 1.002;

/** A flick's speed (px/ms) has to beat this to throw the map, and the glide dies when it
 *  drops below the second. Friction is per 16ms frame, normalised for real frame times. */
const FLICK_MIN_SPEED = 0.35;
const GLIDE_MIN_SPEED = 0.02;
const GLIDE_FRICTION = 0.94;
/** How far back a flick looks for its velocity. Long enough to average out a jittery
 *  last sample, short enough that a pause before release means "stop here". */
const FLICK_WINDOW_MS = 90;

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The camera as the flight sees it: the world point under the middle of the window, and
 *  how much of the world a screen pixel is worth.
 *
 *  Flights interpolate THIS, not the raw translate. Lerping x and y while the scale
 *  changes underneath them is a different path through the world — the ground slides
 *  sideways as it rises, and a fly-in that should have been a straight descent arcs off
 *  and comes back. Interpolating the point being looked at makes the motion mean what it
 *  looks like: the camera travels from one place to another. */
interface Station { wx: number; wy: number; scale: number }

function stationOf(t: Transform, w: number, h: number): Station {
  return { wx: (w / 2 - t.x) / t.scale, wy: (h / 2 - t.y) / t.scale, scale: t.scale };
}

function transformOf(s: Station, w: number, h: number): Transform {
  return { scale: s.scale, x: w / 2 - s.wx * s.scale, y: h / 2 - s.wy * s.scale };
}

export interface MapCamera {
  transform: Transform;
  /** Always the current transform, including mid-flight and mid-drag. Read this from
   *  anything that runs outside the render pass. */
  transformRef: React.RefObject<Transform>;
  /** Put the camera somewhere with no travel: the opening fit, a drag, a wheel tick. */
  jumpTo: (t: Transform) => void;
  /** Fly there. Cancels any flight or glide already running. Falls back to a jump when
   *  the reader has asked for reduced motion, or when the trip isn't worth animating. */
  flyTo: (t: Transform) => void;
  /** Multiply the scale about a screen point. `animate` is for the controls, where the
   *  step is deliberate and a jump reads as a flicker; a wheel wants it false. */
  zoomAbout: (factor: number, anchorX: number, anchorY: number, animate?: boolean) => void;
  /** Stop whatever the camera is doing on its own. */
  halt: () => void;
  dragging: boolean;
  handlers: {
    onPointerDown: (e: React.PointerEvent) => void;
    onPointerMove: (e: React.PointerEvent) => void;
    onPointerUp: (e: React.PointerEvent) => void;
    onPointerCancel: (e: React.PointerEvent) => void;
  };
}

export function useMapCamera(
  containerRef: React.RefObject<HTMLDivElement | null>,
  callbacks: CameraCallbacks,
): MapCamera {
  const [transform, setTransform] = useState<Transform>({ x: 0, y: 0, scale: 1 });
  const transformRef = useRef<Transform>(transform);

  // The one place callbacks are read from, so the handlers below never have to list them
  // as dependencies and never change identity.
  const cbRef = useRef(callbacks);
  useEffect(() => { cbRef.current = callbacks; });

  const rafRef = useRef<number | null>(null);

  // The render is coalesced to one per animation frame; the REF is not.
  //
  // A finger on a modern touchscreen produces pointermove events faster than the display
  // refreshes — 120Hz digitizers against a 60Hz panel are ordinary, and a browser under
  // load will queue several moves between two frames. Rendering each of them means two or
  // three full React passes over the scene for one painted frame: work that is thrown away
  // by definition, and thrown away on exactly the devices that could least afford it.
  //
  // So a gesture writes `transformRef` synchronously — every gesture computes its next
  // transform from the last one, and a frame of lag there would make a drag feel elastic —
  // and asks for a single render on the next frame with whatever the latest value turned
  // out to be. Anything discrete (the opening fit, a wheel tick, the last frame of a
  // flight) skips the queue and renders immediately: those are one-offs, there is nothing
  // to coalesce them with, and a frame of delay on them is visible as a stutter.
  const pendingRef = useRef<number | null>(null);

  const flush = useCallback(() => {
    if (pendingRef.current !== null) {
      cancelAnimationFrame(pendingRef.current);
      pendingRef.current = null;
    }
  }, []);

  const apply = useCallback((t: Transform, coalesce = false) => {
    transformRef.current = t;
    if (!coalesce) {
      flush();
      setTransform(t);
      return;
    }
    if (pendingRef.current !== null) return;   // a render is already queued for this frame
    pendingRef.current = requestAnimationFrame((now) => {
      pendingRef.current = null;
      // Measured here rather than inside the tweens: this fires once per PAINTED frame of
      // camera motion, whatever is driving it, which is the thing the reader experiences
      // as smooth or not. See perf.ts.
      noteCameraFrame(now);
      setTransform(transformRef.current);
    });
  }, [flush]);

  const halt = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  useEffect(() => () => { halt(); flush(); }, [halt, flush]);

  const jumpTo = useCallback((t: Transform) => {
    halt();
    apply({ ...t, scale: clamp(t.scale, MIN_SCALE, MAX_SCALE) });
  }, [apply, halt]);

  const flyTo = useCallback((target: Transform) => {
    halt();
    const el = containerRef.current;
    const to: Transform = { ...target, scale: clamp(target.scale, MIN_SCALE, MAX_SCALE) };
    if (!el || reducedMotion()) { apply(to); return; }
    const rect = el.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (w === 0 || h === 0) { apply(to); return; }

    const from = transformRef.current;
    const ratio = to.scale / from.scale;
    if (
      Math.hypot(to.x - from.x, to.y - from.y) < NEGLIGIBLE_PX &&
      ratio < NEGLIGIBLE_SCALE_RATIO && ratio > 1 / NEGLIGIBLE_SCALE_RATIO
    ) { apply(to); return; }

    const a = stationOf(from, w, h);
    const b = stationOf(to, w, h);
    const dist = Math.hypot(b.wx - a.wx, b.wy - a.wy);

    // How far the trip is in screenfuls, measured at whichever end sees less of the
    // world. Under one screenful the camera can simply slide across; past that it has to
    // pull back to carry the reader over ground they would otherwise never see, which is
    // what a map does when you ask it to go somewhere far away.
    const screenful = Math.max(1, w / Math.min(a.scale, b.scale));
    const screenfuls = dist / screenful;
    // Capped: past a couple of octaves the swoop stops reading as travel and starts
    // reading as the map falling away.
    const arc = clamp(Math.log2(1 + screenfuls) - 0.35, 0, 1.7);

    const duration = Math.min(FLIGHT_MS_MAX, FLIGHT_MS * (1 + 0.35 * arc));
    const logFrom = Math.log(a.scale);
    const logTo = Math.log(b.scale);
    const t0 = performance.now();

    const step = (now: number) => {
      const raw = Math.min(1, (now - t0) / duration);
      // easeInOutCubic, the same curve GraphView's camera uses.
      const k = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;
      if (raw >= 1) {
        rafRef.current = null;
        apply(to);
        return;
      }
      // The dip: zero at both ends by construction, so the flight still lands exactly on
      // the target scale however deep the swoop went.
      const logScale = logFrom + (logTo - logFrom) * k - arc * Math.LN2 * Math.sin(Math.PI * k);
      apply(transformOf({
        wx: a.wx + (b.wx - a.wx) * k,
        wy: a.wy + (b.wy - a.wy) * k,
        scale: clamp(Math.exp(logScale), MIN_SCALE, MAX_SCALE),
      }, w, h), true);
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
  }, [apply, containerRef, halt]);

  const zoomAbout = useCallback((factor: number, anchorX: number, anchorY: number, animate = false) => {
    const t = transformRef.current;
    const newScale = clamp(t.scale * factor, MIN_SCALE, MAX_SCALE);
    const ratio = newScale / t.scale;
    const next = {
      scale: newScale,
      x: anchorX - (anchorX - t.x) * ratio,
      y: anchorY - (anchorY - t.y) * ratio,
    };
    if (animate) flyTo(next); else jumpTo(next);
  }, [flyTo, jumpTo]);

  // -------------------------------------------------------------------------
  // Gestures. Google Maps' set, unchanged in behaviour from when they lived in MapView:
  // - Single-pointer drag: pan, and a flick throws the map
  // - Two-pointer pinch & spread: zoom with continuous focal point & pan
  // - Two-finger quick tap: zoom out (0.6x)
  // - Double-tap: zoom in (1.8x)
  // - Double-tap-and-drag: one-handed vertical zoom
  // - Short move without drag: selection / click
  // -------------------------------------------------------------------------
  const activePointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  const singleDrag = useRef<{ startX: number; startY: number; tx: number; ty: number; moved: boolean } | null>(null);
  const pinchState = useRef<{ dist: number; midX: number; midY: number; moved: boolean; time: number } | null>(null);
  const doubleTapCandidate = useRef<{ anchorX: number; anchorY: number; startY: number; startScale: number; isDragging: boolean } | null>(null);
  const lastTap = useRef<{ x: number; y: number; time: number } | null>(null);
  /** Recent pointer samples, for the flick that throws the map on release. */
  const trail = useRef<{ x: number; y: number; t: number }[]>([]);
  const [dragging, setDragging] = useState(false);

  const glide = useCallback((vx: number, vy: number) => {
    let lastTime = performance.now();
    let dx = vx;
    let dy = vy;
    const step = (now: number) => {
      const dt = Math.max(1, now - lastTime);
      lastTime = now;
      const decay = Math.pow(GLIDE_FRICTION, dt / 16);
      dx *= decay;
      dy *= decay;
      const t = transformRef.current;
      apply({ ...t, x: t.x + dx * dt, y: t.y + dy * dt }, true);
      if (Math.hypot(dx, dy) < GLIDE_MIN_SPEED) { rafRef.current = null; return; }
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
  }, [apply]);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    // Taking hold of the map stops it moving on its own, whatever was moving it.
    halt();
    try {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture might fail on non-touch or unsupported targets
    }
    activePointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.current.size === 1) {
      setDragging(true);
      trail.current = [{ x: e.clientX, y: e.clientY, t: performance.now() }];
      const now = Date.now();
      const prev = lastTap.current;
      const t = transformRef.current;
      if (prev && now - prev.time < 350 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 35) {
        // Double tap / double tap drag candidate
        doubleTapCandidate.current = {
          anchorX: e.clientX,
          anchorY: e.clientY,
          startY: e.clientY,
          startScale: t.scale,
          isDragging: false,
        };
        singleDrag.current = null;
      } else {
        doubleTapCandidate.current = null;
        singleDrag.current = {
          startX: e.clientX,
          startY: e.clientY,
          tx: t.x,
          ty: t.y,
          moved: false,
        };
      }
    } else if (activePointers.current.size === 2) {
      // Two-pointer pinch start
      setDragging(true);
      singleDrag.current = null;
      doubleTapCandidate.current = null;
      const pts = Array.from(activePointers.current.values());
      const d = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchState.current = {
        dist: d,
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2,
        moved: false,
        time: Date.now(),
      };
    }
  }, [halt]);

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    if (!activePointers.current.has(e.pointerId)) {
      cbRef.current.onHover(e.clientX, e.clientY);
      return;
    }
    activePointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Two pointers: Pinch-to-zoom + pan simultaneously
    if (activePointers.current.size >= 2) {
      const pts = Array.from(activePointers.current.values());
      const newDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const newMidX = (pts[0].x + pts[1].x) / 2;
      const newMidY = (pts[0].y + pts[1].y) / 2;

      if (pinchState.current) {
        const { dist: oldDist, midX: oldMidX, midY: oldMidY } = pinchState.current;
        if (Math.abs(newDist - oldDist) > 5 || Math.hypot(newMidX - oldMidX, newMidY - oldMidY) > 5) {
          pinchState.current.moved = true;
        }
        if (oldDist > 0 && newDist > 0) {
          const factor = newDist / oldDist;
          const panX = newMidX - oldMidX;
          const panY = newMidY - oldMidY;
          const t = transformRef.current;
          const newScale = clamp(t.scale * factor, MIN_SCALE, MAX_SCALE);
          const ratio = newScale / t.scale;
          apply({
            scale: newScale,
            x: oldMidX - (oldMidX - t.x) * ratio + panX,
            y: oldMidY - (oldMidY - t.y) * ratio + panY,
          }, true);
        }
        pinchState.current.dist = newDist;
        pinchState.current.midX = newMidX;
        pinchState.current.midY = newMidY;
      }
      return;
    }

    // Single pointer: Double-tap drag (one-handed zoom) or Pan
    if (activePointers.current.size === 1) {
      if (doubleTapCandidate.current) {
        const dy = e.clientY - doubleTapCandidate.current.startY;
        if (Math.abs(dy) >= 8 || doubleTapCandidate.current.isDragging) {
          doubleTapCandidate.current.isDragging = true;
          // One-handed zoom: drag down zooms in, drag up zooms out
          const factor = Math.exp(dy * 0.008);
          const targetScale = clamp(doubleTapCandidate.current.startScale * factor, MIN_SCALE, MAX_SCALE);
          const anchorX = doubleTapCandidate.current.anchorX;
          const anchorY = doubleTapCandidate.current.anchorY;
          const t = transformRef.current;
          const ratio = targetScale / t.scale;
          apply({
            scale: targetScale,
            x: anchorX - (anchorX - t.x) * ratio,
            y: anchorY - (anchorY - t.y) * ratio,
          }, true);
          return;
        }
      }

      if (singleDrag.current) {
        const drag = singleDrag.current;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (Math.hypot(dx, dy) >= 5 && !drag.moved) {
          drag.moved = true;
          cbRef.current.onGrab();
        }
        trail.current.push({ x: e.clientX, y: e.clientY, t: performance.now() });
        if (trail.current.length > 12) trail.current.shift();
        const t = transformRef.current;
        apply({ ...t, x: drag.tx + dx, y: drag.ty + dy }, true);
      }
    }
  }, [apply]);

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    try {
      (e.currentTarget as Element).releasePointerCapture(e.pointerId);
    } catch {
      // Release capture might throw if already released
    }
    const wasTwoPointers = activePointers.current.size >= 2;
    activePointers.current.delete(e.pointerId);

    // Two-finger tap: quick tap with two fingers zooms out
    if (wasTwoPointers && pinchState.current) {
      if (!pinchState.current.moved && Date.now() - pinchState.current.time < 300) {
        zoomAbout(0.6, pinchState.current.midX, pinchState.current.midY);
      }
      pinchState.current = null;
    }

    if (activePointers.current.size === 0) {
      setDragging(false);

      if (doubleTapCandidate.current) {
        if (doubleTapCandidate.current.isDragging) {
          // One-handed zoom ended
          doubleTapCandidate.current = null;
          lastTap.current = null;
        } else {
          // Double-tap zoom in (1.8x) centered at tap location
          zoomAbout(1.8, doubleTapCandidate.current.anchorX, doubleTapCandidate.current.anchorY);
          doubleTapCandidate.current = null;
          lastTap.current = null;
        }
        return;
      }

      if (singleDrag.current) {
        if (!singleDrag.current.moved) {
          // Short move is a tap/click
          lastTap.current = { x: e.clientX, y: e.clientY, time: Date.now() };
          cbRef.current.onGrab();
          cbRef.current.onTap(e.clientX, e.clientY);
        } else {
          // A flick throws the map and it coasts to a stop. Terrain that stops dead
          // under the finger reads as paper; terrain that carries reads as a map.
          const now = performance.now();
          const recent = trail.current.filter((p) => now - p.t <= FLICK_WINDOW_MS);
          const first = recent[0];
          const last = recent[recent.length - 1];
          if (first && last && last.t > first.t) {
            const dt = last.t - first.t;
            const vx = (last.x - first.x) / dt;
            const vy = (last.y - first.y) / dt;
            if (Math.hypot(vx, vy) >= FLICK_MIN_SPEED) glide(vx, vy);
          }
        }
        singleDrag.current = null;
        trail.current = [];
      }
    } else if (activePointers.current.size === 1) {
      // Transition from 2 fingers to 1 finger without jump
      const remaining = activePointers.current.values().next().value;
      if (remaining) {
        const t = transformRef.current;
        singleDrag.current = {
          startX: remaining.x,
          startY: remaining.y,
          tx: t.x,
          ty: t.y,
          moved: true,
        };
        trail.current = [{ x: remaining.x, y: remaining.y, t: performance.now() }];
      }
    }
  }, [glide, zoomAbout]);

  // A cancelled pointer — OS gesture take-over or system swipe
  const onPointerCancel = useCallback((e: React.PointerEvent) => {
    try {
      (e.currentTarget as Element).releasePointerCapture(e.pointerId);
    } catch {
      // Release capture might throw if already released
    }
    activePointers.current.delete(e.pointerId);
    if (activePointers.current.size === 0) {
      setDragging(false);
      singleDrag.current = null;
      pinchState.current = null;
      doubleTapCandidate.current = null;
      trail.current = [];
    }
  }, []);

  // Wheel: always zoom, toward the cursor (Google Maps behavior — pan is drag-only).
  // Never animated: a wheel is already a continuous stream of small steps, and easing
  // each one would lag the hand.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    function onWheel(e: WheelEvent) {
      e.preventDefault();
      halt();
      const rect = el!.getBoundingClientRect();
      const isMouseWheel = !e.ctrlKey && Math.abs(e.deltaY) >= 50;
      const factor = isMouseWheel ? (e.deltaY > 0 ? 0.9 : 1.1) : Math.max(0.1, 1 - e.deltaY * 0.005);
      zoomAbout(factor, e.clientX - rect.left, e.clientY - rect.top);
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [containerRef, halt, zoomAbout]);

  return {
    transform,
    transformRef,
    jumpTo,
    flyTo,
    zoomAbout,
    halt,
    dragging,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel },
  };
}
