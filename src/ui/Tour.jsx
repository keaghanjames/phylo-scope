// A short guided tour: one card per step, pointing at the part of the app it describes.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";

const TOUR = [
  {
    title: "phyloScope in one minute",
    body: "phyloScope makes the kind of tree figure you would build in R with ggtree, ape and phytools, without writing code. The methods are not new. It is a point-and-click route to the same figures, for when you would rather see the result as you shape it.",
  },
  {
    anchor: ".ps-left", tab: "layers", title: "A figure is a stack of layers",
    body: "Each layer draws one thing: tip labels, a heatmap, a clade highlight, a time scale. It is ggtree's grammar, one geom per layer. Click a layer to edit it, untick it to hide it, and use Add layer for more.",
  },
  {
    anchor: ".ps-canvas", side: "overRight", title: "Click the tree itself",
    body: "Click a node to highlight, label, collapse, rotate or reroot its clade. ⇧+click two nodes to select the clade that joins them, and ⌘/Ctrl+click to build a group and see its phylogenetic diversity. Ctrl/⌘+scroll zooms and dragging moves the view.",
  },
  {
    anchor: ".ps-left", tab: "data", title: "Bring your data",
    body: "Load a CSV with tip names in the first column, and its columns can feed heatmaps, bars and colours. Ancestral states come from a quick Mk or Brownian-motion fit in the browser, which matches ape and phytools, or from reconstructions you made in R.",
  },
  {
    anchor: ".ps-left", tab: "figure", title: "Set the size the journal prints",
    body: "Width is in millimetres and fonts are in points, so the figure leaves at its final size and the text stays editable.",
  },
  {
    anchor: "[data-tour='export']", title: "Take it back to R",
    body: "Export editable SVG or PDF for Illustrator or Inkscape, or R code that redraws this figure with ggtree, so the final version can live alongside your analysis.",
  },
  {
    title: "Built on R's tree tools",
    body: "The methods behind phyloScope belong to ggtree (Yu et al. 2017), ape (Paradis & Schliep 2019) and phytools (Revell 2012). Silhouettes come from PhyloPic and its contributors. If a phyloScope figure ends up in a paper, How to cite lists all of them, ready to copy.",
    cite: true,
  },
];

const CARD_W = 340, GAP = 12, PAD = 4;

function place(rect, card, side) {
  const vw = window.innerWidth, vh = window.innerHeight, h = card?.offsetHeight || 220;
  if (!rect) return { left: (vw - CARD_W) / 2, top: Math.max(24, (vh - h) / 2) };
  const clampY = (y) => Math.min(Math.max(16, y), vh - h - 16);
  const clampX = (x) => Math.min(Math.max(16, x), vw - CARD_W - 16);
  if (side === "overRight") return { left: vw - CARD_W - 16, top: clampY(rect.top + 24) };
  if (rect.right + GAP + CARD_W < vw - 16) return { left: rect.right + GAP, top: clampY(rect.top + 24) };
  if (rect.left - GAP - CARD_W > 16) return { left: rect.left - GAP - CARD_W, top: clampY(rect.top + 24) };
  if (rect.bottom + GAP + h < vh - 16) return { left: clampX(rect.left), top: rect.bottom + GAP };
  return { left: (vw - CARD_W) / 2, top: Math.max(24, (vh - h) / 2) };
}

export function Tour({ step, setStep, onClose, setTab, onCite }) {
  const s = TOUR[step];
  const [rect, setRect] = useState(null);
  const [pos, setPos] = useState(null);
  const [card, setCard] = useState(null);

  useEffect(() => { if (s.tab) setTab(s.tab); }, [s, setTab]);
  useLayoutEffect(() => {
    const measure = () => {
      const el = s.anchor ? document.querySelector(s.anchor) : null;
      const r = el ? el.getBoundingClientRect() : null;
      setRect(r);
      setPos(place(r, card, s.side));
    };
    measure();
    const id = requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    return () => { cancelAnimationFrame(id); window.removeEventListener("resize", measure); };
  }, [s, card]);
  // capture phase, so the tour handles its keys before the app's own shortcuts re-render the page
  const live = useRef({});
  useLayoutEffect(() => { live.current = { step, setStep, onClose }; });
  useEffect(() => {
    const key = (e) => {
      const { step: i, setStep: go, onClose: close } = live.current;
      if (e.key === "Escape") { e.stopPropagation(); close(); }
      else if (e.key === "ArrowRight" && i < TOUR.length - 1) { e.stopPropagation(); go(i + 1); }
      else if (e.key === "ArrowLeft" && i > 0) { e.stopPropagation(); go(i - 1); }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);

  const last = step === TOUR.length - 1;
  return (
    <div className="ps-tour" onClick={(e) => e.stopPropagation()}>
      {rect
        ? <div className="ps-tour-spot" style={{ left: rect.left - PAD, top: rect.top - PAD, width: rect.width + 2 * PAD, height: rect.height + 2 * PAD }} />
        : <div className="ps-tour-dim" />}
      <div className="ps-tour-card" ref={setCard} role="dialog" aria-label={s.title} style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }}>
        <div className="ps-tour-head">
          <span className="ps-tour-count">{step + 1} of {TOUR.length}</span>
          <button type="button" className="ps-x" title="Close the tour" onClick={onClose}><X className="ps-ico" /></button>
        </div>
        <h3>{s.title}</h3>
        <p>{s.body}</p>
        <div className="ps-tour-actions">
          {s.cite && <button type="button" className="ps-link" onClick={onCite}>How to cite</button>}
          <span className="ps-tour-spacer" />
          {step > 0 && <button type="button" className="ps-btn" onClick={() => setStep(step - 1)}>Back</button>}
          <button type="button" className="ps-btn primary" onClick={() => (last ? onClose() : setStep(step + 1))}>{last ? "Done" : step === 0 ? "Start" : "Next"}</button>
        </div>
      </div>
    </div>
  );
}
