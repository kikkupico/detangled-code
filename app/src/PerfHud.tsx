// A frame-time meter for the map, so "is it smooth?" has an answer other than opinion.
//
// Rendering work on a graph canvas is invisible until it isn't: everything looks fine on
// the machine it was written on, and the phone that stutters is somewhere else. This puts
// the numbers on screen — the tier that was picked and what it was picked from, the live
// frame time as a strip you can watch while you drag, and how much scene is actually being
// drawn — so a change can be checked rather than assumed.
//
// Opt-in only (`?perf-hud=1`), because the honest way to measure a frame budget is not to
// spend part of it on a meter: this is the one place in the app that deliberately keeps a
// standing animation frame, and it only exists when somebody asked for it.
import { useEffect, useRef, useState } from "react";
import { perfSignals, perfTier, setPerfOverride, type PerfTier } from "./perf";
import "./PerfHud.css";

/** How many frames the strip shows. At 60Hz that is two seconds of history, which is long
 *  enough to hold a whole flick-and-glide. */
const HISTORY = 120;
/** The strip's ceiling. A bar that reaches the top is a frame that took 50ms — well past
 *  anything that reads as motion. */
const WORST_MS = 50;
const BUDGET_MS = 1000 / 60;

export default function PerfHud() {
  const [tier, setTier] = useState<PerfTier>(perfTier());
  const [stats, setStats] = useState({ fps: 0, p95: 0, worst: 0, elements: 0 });
  const barsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const times: number[] = [];
    let last = performance.now();
    let raf = 0;
    let lastPaint = 0;

    const tick = (now: number) => {
      const dt = now - last;
      last = now;
      // A tab returning from the background reports one enormous frame that says nothing
      // about how fast the device is.
      if (dt < 1000) {
        times.push(dt);
        if (times.length > HISTORY) times.shift();
      }

      // The strip is written straight to the DOM rather than rendered: a meter that
      // re-renders React sixty times a second would be measuring itself.
      const bars = barsRef.current;
      if (bars) {
        const kids = bars.children;
        for (let i = 0; i < kids.length; i++) {
          const v = times[times.length - kids.length + i];
          const el = kids[i] as HTMLElement;
          if (v === undefined) { el.style.height = "0%"; el.className = "perf-hud-bar"; continue; }
          el.style.height = `${Math.min(100, (v / WORST_MS) * 100)}%`;
          el.className = `perf-hud-bar${v > BUDGET_MS * 2 ? " perf-hud-bar--bad" : v > BUDGET_MS * 1.25 ? " perf-hud-bar--slow" : ""}`;
        }
      }

      // The written-out numbers move four times a second. Any faster and they are a blur
      // rather than a reading.
      if (now - lastPaint > 250 && times.length > 8) {
        lastPaint = now;
        const sorted = [...times].sort((a, b) => a - b);
        const mean = times.reduce((a, b) => a + b, 0) / times.length;
        setStats({
          fps: Math.round(1000 / mean),
          p95: Math.round(sorted[Math.floor(sorted.length * 0.95)]),
          worst: Math.round(sorted[sorted.length - 1]),
          elements: document.querySelectorAll(".map-svg *, .graph-view-svg *").length,
        });
        setTier(perfTier());
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="perf-hud" role="status" aria-label="Rendering performance">
      <div className="perf-hud-head">
        <span className={`perf-hud-tier perf-hud-tier--${tier}`}>{tier}</span>
        <span className="perf-hud-fps">{stats.fps} fps</span>
      </div>
      <div className="perf-hud-strip" ref={barsRef} aria-hidden="true">
        {Array.from({ length: HISTORY }, (_, i) => <i key={i} className="perf-hud-bar" />)}
      </div>
      <dl className="perf-hud-rows">
        <div><dt>p95 frame</dt><dd>{stats.p95} ms</dd></div>
        <div><dt>worst frame</dt><dd>{stats.worst} ms</dd></div>
        <div><dt>svg elements</dt><dd>{stats.elements}</dd></div>
        {perfSignals().map((s) => (
          <div key={s.label}><dt>{s.label}</dt><dd>{s.value}</dd></div>
        ))}
      </dl>
      <div className="perf-hud-actions">
        <button type="button" onClick={() => { setPerfOverride("full"); setTier(perfTier()); }}>full</button>
        <button type="button" onClick={() => { setPerfOverride("lite"); setTier(perfTier()); }}>lite</button>
        <button type="button" onClick={() => { setPerfOverride("auto"); setTier(perfTier()); }}>auto</button>
      </div>
    </div>
  );
}
