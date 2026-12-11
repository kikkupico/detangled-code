import { useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { classifyWidget } from "./widget";
import "./WidgetBlock.css";

// Renders a ```widget fenced block from node content. Widget markup is
// untrusted stored content (graphs are shareable links — threat model is
// stored XSS), so it never touches the app DOM unsanitized:
//   - no <script>  → DOMPurify, then inlined in a Shadow DOM (inherits app
//     fonts/colors; any widget <style> stays scoped to the shadow tree)
//   - has <script> → sandboxed srcdoc iframe with an opaque origin (no
//     cookies, no parent DOM, no network via its meta CSP)
export default function WidgetBlock({ source }: { source: string }) {
  const mode = classifyWidget(source);
  if (mode === "empty") return null;
  if (mode === "oversize") return null;
  return mode === "iframe" ? <IframeWidget source={source} /> : <InlineWidget source={source} />;
}

const PURIFY_CONFIG = {
  USE_PROFILES: { html: true, svg: true, svgFilters: true },
  // DOMPurify defaults already strip on* handlers and javascript:/vbscript:
  // URIs; this list removes embedding/forms/head-level tags a widget never
  // needs. <style> stays allowed — the Shadow DOM scopes it.
  FORBID_TAGS: [
    "script", "foreignObject", "iframe", "object", "embed",
    "form", "input", "textarea", "select", "link", "meta", "base",
  ],
  FORBID_ATTR: ["autofocus"],
};

function InlineWidget({ source }: { source: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const clean = useMemo(() => DOMPurify.sanitize(source, PURIFY_CONFIG), [source]);

  // Written imperatively because React cannot render into a shadow root; the
  // host div has no other children, so nothing else competes with this write.
  // Shadow DOM here is style containment, not a security boundary — DOMPurify
  // above is the security layer.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !clean) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<style>svg{max-width:100%;height:auto}</style>${clean}`;
  }, [clean]);

  if (!clean.trim()) return null;
  return <div ref={hostRef} className="widget-block widget-block--inline" />;
}

const DEFAULT_FRAME_HEIGHT = 220;
const MIN_FRAME_HEIGHT = 40;
const MAX_FRAME_HEIGHT = 800;

function buildSrcdoc(source: string): string {
  // The meta CSP is defense-in-depth: even a scripted widget cannot reach the
  // network (no exfiltration, no tracking pixels).
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;">
<style>body{margin:0;font-family:system-ui,sans-serif}svg{max-width:100%;height:auto}</style>
</head><body>${source}
<script>
(function () {
  function post() {
    parent.postMessage({ type: "detangled-widget-height",
                         height: document.documentElement.scrollHeight }, "*");
  }
  new ResizeObserver(post).observe(document.documentElement);
  addEventListener("load", post);
})();
</script></body></html>`;
}

function IframeWidget({ source }: { source: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(DEFAULT_FRAME_HEIGHT);

  useEffect(() => {
    // Sandboxed srcdoc frames have origin "null", so validate the sender by
    // window identity rather than event.origin.
    function onMessage(event: MessageEvent) {
      if (event.source !== frameRef.current?.contentWindow) return;
      if (event.data?.type !== "detangled-widget-height") return;
      const h = Number(event.data.height);
      if (!Number.isFinite(h)) return;
      setHeight(Math.min(MAX_FRAME_HEIGHT, Math.max(MIN_FRAME_HEIGHT, Math.ceil(h))));
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <iframe
      ref={frameRef}
      // allow-scripts only — never allow-same-origin: the frame must keep an
      // opaque origin so widget code can't reach cookies, storage, or the
      // graph key in the parent's URL fragment.
      sandbox="allow-scripts"
      srcDoc={buildSrcdoc(source)}
      loading="lazy"
      title="Interactive widget"
      className="widget-block widget-block--frame"
      style={{ width: "100%", height, border: "none", display: "block" }}
    />
  );
}
