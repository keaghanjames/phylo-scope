import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { parseTreeText } from "../core/io/nexus.js";
import { toNewick } from "../core/io/newick.js";
import { parseAncTable } from "../core/ancimport.js";
import { parseDelimited, toCSV } from "../core/io/table.js";
import { assignIds, ladderize, rotate, reroot, midpointRoot, extract, dropTips, findById, descendantTips, isTip, tipNames, annotationKeys, supportOf, countTips } from "../core/tree.js";
import { renderFigure, joinTipData } from "../core/render.js";
import { firstSilhouette } from "./phylopic.js";
import { sceneToSVG } from "../core/svg.js";
import { sceneToPDF } from "../core/pdf.js";
import { figureToR } from "../core/rcode.js";
import { MultiPanel, SearchBox, NoteEditor, LTTModal, SourceModal, CiteModal, WhatsNewModal, FeedbackModal, DataTableModal, GroupsModal } from "./Extras.jsx";
import { connectingEdges, nodeHeight, cladePD, rootPath, hasLengths, selectionMRCA, withNotes } from "../core/treestats.js";
import { detectType } from "../core/io/table.js";
import { defaultSpec, makeLayer, LAYER_TYPES, renameColumn } from "../core/spec.js";
import { EXAMPLES, presetSpec } from "../core/presets.js";
import { SEQUENTIAL, QUALITATIVE, makeColorScale, scaleCfg, parseHexList } from "../core/scales.js";
import { LAYER_GROUPS } from "./schemas.js";
import { silhouetteCredits } from "../core/silhouette.js";
import LayerInspector from "./LayerInspector.jsx";
import { Row, Num, Bool, Select, Color, Section, Text } from "./Fields.jsx";
import "./studio.css";
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, Compass, Copy, Minus, Plus, Redo2, Undo2, X } from "lucide-react";
import { Tour } from "./Tour.jsx";

const BASE = import.meta.env.BASE_URL;
/* global __PHYLOSCOPE_BUILD__ */
const BUILD = typeof __PHYLOSCOPE_BUILD__ !== "undefined" ? __PHYLOSCOPE_BUILD__ : "dev";
const STORE_KEY = "phyloscope2-project";

// ------------------------------------------------------------ document state + history
function docReducer(state, action) {
  switch (action.type) {
    case "set": {
      const next = typeof action.fn === "function" ? action.fn(state.doc) : action.fn;
      if (next === state.doc) return state;
      const past = action.coalesce && state.lastKey === action.coalesce ? state.past : [...state.past, state.doc].slice(-80);
      return { doc: next, past, future: [], lastKey: action.coalesce || null };
    }
    case "reset": return { doc: action.doc, past: [], future: [], lastKey: null };
    case "undo": if (!state.past.length) return state;
      return { doc: state.past[state.past.length - 1], past: state.past.slice(0, -1), future: [state.doc, ...state.future], lastKey: null };
    case "redo": if (!state.future.length) return state;
      return { doc: state.future[0], past: [...state.past, state.doc], future: state.future.slice(1), lastKey: null };
    default: return state;
  }
}

function loadStored() {
  try { const s = localStorage.getItem(STORE_KEY); return s ? JSON.parse(s) : null; } catch { return null; }
}

function download(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
}

const commonGenus = (names) => {
  const g = names.map((n) => String(n).split(/[_\s]/)[0]);
  return g.length && g.every((x) => x === g[0]) ? g[0] : null;
};

const MIN_ZOOM = 0.05, MAX_ZOOM = 500;

export default function Studio() {
  const [st, dispatch] = useReducer(docReducer, null, () => ({ doc: loadStored()?.doc || null, past: [], future: [], lastKey: null }));
  const doc = st.doc; // { tree, table, spec, name }
  const [selected, setSelected] = useState(null);
  const [hover, setHover] = useState(null);
  const [tab, setTab] = useState("layers");
  const [tour, setTour] = useState(null);
  const [activeLayer, setActiveLayer] = useState(null);
  const [view, setView] = useState(null); // null = fit the page; else { z, ox, oy }: zoom and the figure point at the canvas's top-left corner
  const [msg, setMsg] = useState(null);
  const [showPaste, setShowPaste] = useState(false);
  const [menu, setMenu] = useState(null);
  const [trees, setTrees] = useState(null); // multiple trees from one file
  const [multi, setMulti] = useState(() => new Set()); // ⌘/Ctrl+click group
  const [query, setQuery] = useState("");
  const [modal, setModal] = useState(() => (localStorage.getItem("phyloscope2-seen-news") ? null : "news"));
  const [focusId, setFocusId] = useState(null); // view one clade without editing the tree
  const canvasRef = useRef(null);
  const [asrStore] = useState(() => ({ current: new Map() })); // cache of ancestral-state fits, reset when tree/data change
  const asrCache = asrStore;
  const [canvasSize, setCanvasSize] = useState({ w: 900, h: 700 });
  useEffect(() => {
    const el = canvasRef.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setCanvasSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc == null]); // eslint-disable-line react-hooks/exhaustive-deps

  const setDoc = useCallback((fn, coalesce) => dispatch({ type: "set", fn, coalesce }), []);
  const setSpec = useCallback((fn, coalesce) => setDoc((d) => ({ ...d, spec: typeof fn === "function" ? fn(d.spec) : fn }), coalesce), [setDoc]);

  // autosave
  useEffect(() => {
    if (!doc) return;
    const t = setTimeout(() => { try { localStorage.setItem(STORE_KEY, JSON.stringify({ doc })); } catch { /* quota */ } }, 400);
    return () => clearTimeout(t);
  }, [doc]);

  // keyboard shortcuts
  useEffect(() => {
    const onKey = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); dispatch({ type: e.shiftKey ? "redo" : "undo" }); }
      else if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); dispatch({ type: "redo" }); }
      else if (e.key === "Escape") { setSelected(null); setMulti(new Set()); setMenu(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const flash = (text, kind = "info") => { setMsg({ text, kind }); setTimeout(() => setMsg((m) => (m && m.text === text ? null : m)), 5000); };

  // ------------------------------------------------------------ figure
  const fig = useMemo(() => {
    if (!doc?.tree) return null;
    const t = focusId != null ? findById(doc.tree, focusId) : null;
    const tree = t && !isTip(t) ? { ...t, length: null } : doc.tree;
    try { return renderFigure({ tree, table: doc.table, spec: doc.spec, anc: doc.anc, asrCache: tree === doc.tree ? asrCache.current : new Map() }); }
    catch (e) { console.error(e); return { error: e.message }; }
  }, [doc, asrCache, focusId]);

  // The canvas is a window onto the figure: the drawing is one SVG sized to the canvas whose viewBox
  // follows the view, so zooming deep into a large tree stays cheap and sharp.
  const fitView = useMemo(() => {
    if (!fig || fig.error) return { z: 1, ox: 0, oy: 0 };
    const z = Math.max(0.05, Math.min((canvasSize.w - 60) / fig.width, (canvasSize.h - 100) / fig.height, 3));
    return { z, ox: -(canvasSize.w / z - fig.width) / 2, oy: -30 / z };
  }, [fig, canvasSize]);
  const v = view ?? fitView;
  const z = v.z;
  const clampView = useCallback((nv) => {
    if (!fig || fig.error) return nv;
    const cw = canvasSize.w / nv.z, ch = canvasSize.h / nv.z, keep = 60 / nv.z; // keep a strip of the page in sight
    return { z: nv.z, ox: Math.min(Math.max(nv.ox, keep - cw), fig.width - keep), oy: Math.min(Math.max(nv.oy, keep - ch), fig.height - keep) };
  }, [fig, canvasSize]);
  const viewBox = `${+v.ox.toFixed(4)} ${+v.oy.toFixed(4)} ${+(canvasSize.w / z).toFixed(4)} ${+(canvasSize.h / z).toFixed(4)}`;

  const svgString = useMemo(() => (fig && !fig.error ? sceneToSVG(fig, { pretty: false, standalone: false }) : ""), [fig]);
  const drawRef = useRef(null);
  // the drawing is put in place by hand, so React never rewrites it and only its viewBox changes on pan and zoom
  const applyView = () => {
    const el = drawRef.current?.firstElementChild; if (!el) return;
    el.setAttribute("viewBox", viewBox); el.setAttribute("width", String(canvasSize.w)); el.setAttribute("height", String(canvasSize.h));
    el.setAttribute("preserveAspectRatio", "xMinYMin meet");
  };
  useLayoutEffect(() => {
    if (!drawRef.current) return;
    drawRef.current.innerHTML = svgString; applyView();
  }, [svgString, fig?.error, doc == null]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(applyView, [viewBox, canvasSize]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ loading
  function loadAncText(text, name) {
    try {
      let originalTree = null;
      if (doc.original) { try { originalTree = parseTreeText(doc.original)[0].tree; } catch { originalTree = null; } }
      const anc = parseAncTable(text, { currentTree: doc.tree, originalTree, name });
      if (!anc.entries.length) { flash("No rows in that file matched a node of this tree. The first column should hold ape node numbers, node labels, or two tip names joined by |.", "error"); return; }
      setDoc((d) => ({ ...d, anc }));
      flash(`Loaded ancestral states for ${anc.entries.length} nodes${anc.unmatched.length ? `; ${anc.unmatched.length} rows matched no node` : ""}.`);
    } catch (e) { flash("Couldn't read that file: " + e.message, "error"); }
  }
  function loadTreeText(text, name) {
    let parsed;
    try { parsed = parseTreeText(text); } catch (e) { flash("Couldn't read that tree: " + e.message, "error"); return; }
    if (!parsed.length) { flash("No tree found in that file.", "error"); return; }
    if (parsed.length > 1) { setTrees({ list: parsed, name }); }
    applyTree(parsed[0].tree, name);
  }
  function applyTree(tree0, name) {
    const original = toNewick(tree0, { annotations: false }); // file order, for ape node numbers in imported ancestral states
    const tree = assignIds(ladderize(assignIds(tree0)));
    setSelected(null); asrCache.current.clear();
    if (doc) setDoc((d) => ({ ...d, tree, original, anc: null, name: name || d.name, spec: { ...d.spec, collapsed: {}, scaled: {}, layers: d.spec.layers.map((l) => ("nodeId" in l ? { ...l, nodeId: null } : l)) } }));
    else dispatch({ type: "reset", doc: { tree, original, table: null, spec: defaultSpec(), name: name || "tree" } });
    flash(`Loaded ${countTips(tree)} tips.`);
  }
  function loadTableText(text, name) {
    let t;
    try { t = parseDelimited(text); } catch (e) { flash("Couldn't read that table: " + e.message, "error"); return; }
    asrCache.current.clear();
    setDoc((d) => ({ ...d, table: { ...t, name } }));
    setTab("data");
  }
  async function pickFile(accept, cb) {
    const inp = document.createElement("input"); inp.type = "file"; inp.accept = accept;
    inp.onchange = async () => { const f = inp.files[0]; if (f) cb(await f.text(), f.name); };
    inp.click();
  }
  async function loadExample(ex) {
    setMenu(null);
    try {
      const tt = await (await fetch(BASE + "examples/" + ex.tree)).text();
      const t0 = parseTreeText(tt)[0].tree;
      const original = toNewick(t0, { annotations: false });
      const tree = assignIds(ladderize(assignIds(t0)));
      const table = ex.data ? { ...parseDelimited(await (await fetch(BASE + "examples/" + ex.data)).text()), name: ex.data } : null;
      asrCache.current.clear(); setSelected(null); setActiveLayer(null); setView(null);
      const spec = presetSpec(ex.id, tree, table);
      dispatch({ type: "set", fn: { tree, original, table, spec, name: ex.id } });
      // examples can ask for PhyloPic silhouettes by name; fetch them now, from the user's browser
      const want = spec.layers.filter((l) => l.type === "silhouette" && l.autoFetch && !l.image);
      if (want.length) {
        flash(`Fetching ${want.length} silhouettes from PhyloPic…`);
        const got = new Map(); const missing = [];
        await Promise.all(want.map(async (l) => {
          try { const im = await firstSilhouette(l.search); if (im) got.set(l.id, im); else missing.push(l.search); } catch { missing.push(l.search); }
        }));
        setSpec((s) => ({ ...s, layers: s.layers.map((l) => (got.has(l.id) ? { ...l, image: got.get(l.id), autoFetch: false } : l)) }), "example-silhouettes");
        flash(missing.length ? `PhyloPic didn't return silhouettes for ${missing.join(", ")}; you can pick them in the Layers tab.` : `Added ${got.size} silhouettes from PhyloPic.`, missing.length ? "error" : "info");
      }
    } catch (e) { flash("Couldn't load the example: " + e.message, "error"); }
  }
  function saveProject() {
    download((doc.name || "figure").replace(/\.[^.]+$/, "") + ".phyloscope.json", JSON.stringify({ app: "phyloScope", version: 2, doc }, null, 1), "application/json");
  }
  function openProject() {
    pickFile(".json", (text) => {
      try {
        const j = JSON.parse(text);
        if (!j.doc?.tree || !j.doc?.spec) throw new Error("not a phyloScope project");
        asrCache.current.clear(); setSelected(null);
        dispatch({ type: "set", fn: { ...j.doc, spec: { ...defaultSpec(), ...j.doc.spec } } });
      } catch (e) { flash("Couldn't open project: " + e.message, "error"); }
    });
  }

  // ------------------------------------------------------------ export
  const base = (doc?.name || "figure").replace(/\.[^.]+$/, "");
  function exportSVG() { download(base + ".svg", sceneToSVG(fig, { title: base }), "image/svg+xml"); setMenu(null); }
  function exportPDF() { sceneToPDF(fig).save(base + ".pdf"); setMenu(null); }
  function exportPNG(dpi) {
    setMenu(null);
    const svg = sceneToSVG(fig, { title: base });
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    img.onload = () => {
      const s = dpi / 72; const c = document.createElement("canvas");
      c.width = Math.round(fig.width * s); c.height = Math.round(fig.height * s);
      const ctx = c.getContext("2d"); ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => download(`${base}-${dpi}dpi.png`, b), "image/png");
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }
  function exportR() {
    const nm = base.replace(/[^A-Za-z0-9_-]+/g, "_") || "figure";
    download(nm + "-ggtree.R", figureToR({ tree: doc.tree, table: doc.table, spec: doc.spec, anc: doc.anc, fig, name: nm, build: BUILD }), "text/plain");
    setMenu(null);
  }
  function exportNewick(notes = false) { download(base + (notes ? "-notes" : "") + ".nwk", toNewick(notes ? withNotes(doc.tree, doc.spec.notes?.items) : doc.tree), "text/plain"); setMenu(null); }
  const hasNotes = Object.keys(doc?.spec?.notes?.items || {}).length > 0;

  // phyloScope 1 selection: click selects, ⌘/Ctrl+click builds a group, ⇧+click selects the clade joining them
  function clickNode(id, e) {
    const ids = Array.isArray(id) ? id : [id];
    if (e.metaKey || e.ctrlKey) {
      setMulti((prev) => {
        let base = new Set(prev);
        if (prev.size === 0 && selected != null) { const sn = findById(doc.tree, selected); base = new Set(sn ? (isTip(sn) ? [sn.id] : descendantTips(sn).map((t) => t.id)) : []); }
        ids.forEach((i) => { if (base.has(i) && ids.length === 1) base.delete(i); else base.add(i); });
        return base;
      });
      setSelected(null);
    } else if (e.shiftKey && (selected != null || multi.size > 0)) {
      const base = new Set(multi); if (selected != null) base.add(selected); ids.forEach((i) => base.add(i));
      const m = selectionMRCA(doc.tree, base);
      if (m != null) { setSelected(m); setMulti(new Set()); }
    } else if (ids.length > 1) { setMulti(new Set(ids)); setSelected(null); }
    else { setSelected(id === selected ? null : id); setMulti(new Set()); }
  }
  // overlay: the ⌘/Ctrl+click group, the branches joining it, and search matches
  const overlay = useMemo(() => {
    const out = { edges: [], marks: [] };
    if (!doc?.tree || !fig || fig.error) return out;
    if (multi.size) {
      const par = new Map(); (function rec(n) { (n.children || []).forEach((c) => { par.set(c.id, n.id); rec(c); }); })(doc.tree);
      connectingEdges(doc.tree, multi).forEach((id) => { const p = par.get(id); if (fig.nodeMeta.has(id) && fig.nodeMeta.has(p)) out.edges.push([p, id]); });
      multi.forEach((id) => out.marks.push([id, "ps-mark-multi"]));
    }
    const q = query.trim().toLowerCase().replace(/_/g, " ");
    if (q) fig.nodeMeta.forEach((m, id) => { if (m.tip && m.name && m.name.toLowerCase().replace(/_/g, " ").includes(q)) out.marks.push([id, "ps-mark-match"]); });
    return out;
  }, [doc, fig, multi, query]);
  function edgePath(pid, cid) {
    const a = fig.nodeMeta.get(pid).xy, b = fig.nodeMeta.get(cid).xy;
    const g = fig.geom || {};
    if (g.kind === "cart" && ["rectangular", "roundrect"].includes(doc.spec.layout.type)) {
      const corner = g.dir === "down" || g.dir === "up" ? [b[0], a[1]] : [a[0], b[1]];
      return `M${a[0]},${a[1]}L${corner[0]},${corner[1]}L${b[0]},${b[1]}`;
    }
    return `M${a[0]},${a[1]}L${b[0]},${b[1]}`;
  }

  // ------------------------------------------------------------ node actions
  const selNode = doc?.tree && selected != null ? findById(doc.tree, selected) : null;
  const describeNode = (id) => {
    if (id == null || !doc?.tree) return "none";
    const n = findById(doc.tree, id); if (!n) return "missing";
    if (isTip(n)) return n.name;
    const t = descendantTips(n);
    return `${t.length} tips (${t[0].name.replace(/_/g, " ")} … ${t[t.length - 1].name.replace(/_/g, " ")})`;
  };
  function addLayer(type, props = {}) {
    const l = makeLayer(type, props);
    setSpec((s) => ({ ...s, layers: [...s.layers, l] }));
    setActiveLayer(l.id); setTab("layers"); setMenu(null);
    return l;
  }
  // collapse / label / highlight / add silhouettes for every group named in a data column
  async function applyGroups(kind, groups) {
    const PAL = ["#E69F00", "#56B4E9", "#009E73", "#F0E442", "#0072B2", "#D55E00", "#CC79A7", "#999999"];
    // nested groups: keep the outer one only when collapsing
    if (kind === "collapse") {
      setSpec((s) => {
        const c = { ...s.collapsed };
        groups.forEach((g) => { if (g.n > 1) c[g.mrcaId] = { ...(c[g.mrcaId] || {}), label: `${g.value} (${g.n})` }; });
        return { ...s, collapsed: c };
      });
      flash(`Collapsed ${groups.filter((g) => g.n > 1).length} clades.`);
      return;
    }
    if (kind === "label") {
      const ls = groups.map((g) => makeLayer("cladeLabel", { nodeId: g.mrcaId, text: g.value }));
      setSpec((s) => ({ ...s, layers: [...s.layers, ...ls] })); setTab("layers"); flash(`Added ${ls.length} clade labels.`); return;
    }
    if (kind === "highlight") {
      const ls = groups.map((g, i) => makeLayer("highlight", { nodeId: g.mrcaId, fill: PAL[i % PAL.length], label: g.value, legend: true }));
      setSpec((s) => ({ ...s, layers: [...ls, ...s.layers] })); setTab("layers"); flash(`Added ${ls.length} highlights.`); return;
    }
    if (kind === "silhouette") {
      flash(`Looking up ${groups.length} silhouettes on PhyloPic…`);
      const ls = []; const missing = [];
      for (const g of groups) {
        let image = null;
        try { image = await firstSilhouette(g.value); } catch { image = null; }
        if (!image) missing.push(g.value);
        ls.push(makeLayer("silhouette", { anchor: "attached", nodeId: g.mrcaId, place: "aligned", search: g.value, image }));
      }
      setSpec((s) => ({ ...s, layers: [...s.layers, ...ls] })); setTab("layers");
      flash(missing.length ? `Added ${ls.length} silhouettes. Pick one by hand for: ${missing.join(", ")}.` : `Added ${ls.length} silhouettes from PhyloPic.`, missing.length ? "error" : undefined);
    }
  }
  const guessName = (n) => commonGenus(descendantTips(n).map((t) => t.name)) || "Clade";
  const treeEdit = (fn, keepSel = true) => { asrCache.current.clear(); setDoc((d) => ({ ...d, tree: assignIds(fn(d.tree)) })); if (!keepSel) setSelected(null); };

  // ------------------------------------------------------------ canvas interaction
  // zoom keeps the point under the cursor (or the centre of the view) where it is
  const zoomTo = (next, clientX, clientY) => {
    const cr = canvasRef.current?.getBoundingClientRect();
    const px = cr && clientX != null ? clientX - cr.left : canvasSize.w / 2, py = cr && clientY != null ? clientY - cr.top : canvasSize.h / 2;
    const nz = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next));
    const fx = v.ox + px / v.z, fy = v.oy + py / v.z;
    setView(clampView({ z: nz, ox: fx - px / nz, oy: fy - py / nz }));
  };
  const onWheel = (e) => {
    if (e.target.closest?.(".ps-zoom")) return;
    e.preventDefault();
    if (!(e.ctrlKey || e.metaKey)) { // plain scroll (or two fingers on a trackpad) moves the view
      const k = e.deltaMode === 1 ? 16 : 1;
      const dx = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k, dy = (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * k;
      setView(clampView({ ...v, ox: v.ox + dx / z, oy: v.oy + dy / z }));
      return;
    }
    const step = Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * (e.deltaMode === 1 ? 0.04 : 0.0025));
    zoomTo(z * step, e.clientX, e.clientY);
  };

  // pan: hold the left button on the canvas and drag (a drag doesn't count as a click)
  const panRef = useRef(null);
  const [panning, setPanning] = useState(false);
  const onPanDown = (e) => {
    if (e.button !== 0 || e.target.closest?.(".ps-hit-sil, .ps-zoom, .ps-focus-back, button, input, select, textarea")) return;
    panRef.current = { x: e.clientX, y: e.clientY, v0: v, moved: false, id: e.pointerId };
  };
  const onPanMove = (e) => {
    const p = panRef.current; if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (!p.moved && Math.hypot(dx, dy) < 4) return;
    if (!p.moved) { p.moved = true; setPanning(true); canvasRef.current.setPointerCapture?.(p.id); }
    setView(clampView({ z: p.v0.z, ox: p.v0.ox - dx / p.v0.z, oy: p.v0.oy - dy / p.v0.z }));
  };
  const onPanUp = () => {
    const p = panRef.current; panRef.current = null;
    if (p?.moved) { setPanning(false); dragged.current = true; setTimeout(() => { dragged.current = false; }, 0); }
  };
  const dragged = useRef(false);
  const swallowClickAfterPan = (e) => { if (dragged.current) { e.stopPropagation(); e.preventDefault(); dragged.current = false; } };
  useEffect(() => {
    const el = canvasRef.current; if (!el) return;
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  // drag silhouettes on the canvas: free ones move, attached ones get nudged
  const dragRef = useRef(null);
  const startDrag = (e, meta) => {
    e.stopPropagation(); e.preventDefault();
    const l = doc.spec.layers.find((x) => x.id === meta.id); if (!l) return;
    setActiveLayer(l.id); setTab("layers");
    dragRef.current = { id: l.id, x0: e.clientX, y0: e.clientY, free: l.anchor === "free" || l.type === "textBox", ox: l.anchor === "free" || l.type === "textBox" ? (l.x ?? meta.cx) : (l.offsetX || 0), oy: l.anchor === "free" || l.type === "textBox" ? (l.y ?? meta.cy) : (l.offsetY || 0) };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const moveDrag = (e) => {
    const d = dragRef.current; if (!d) return;
    const dx = (e.clientX - d.x0) / z, dy = (e.clientY - d.y0) / z;
    const r = (v) => Math.round(v * 2) / 2;
    const clamp = (v, hi) => Math.min(Math.max(v, 0), hi); // keep a free silhouette's centre on the page
    setSpec((s) => ({ ...s, layers: s.layers.map((x) => (x.id !== d.id ? x : d.free ? { ...x, x: r(clamp(d.ox + dx, fig?.width ?? Infinity)), y: r(clamp(d.oy + dy, fig?.height ?? Infinity)) } : { ...x, offsetX: r(d.ox + dx), offsetY: r(d.oy + dy) })) }), "drag:" + d.id);
  };
  const endDrag = () => { dragRef.current = null; };

  const ctx = useMemo(() => ({
    columns: doc?.table ? doc.table.columns.filter((c) => c.type !== "key") : [],
    annotationKeys: doc?.tree ? annotationKeys(doc.tree) : [],
    tipNames: doc?.tree ? tipNames(doc.tree) : [],
    ancColumns: doc?.anc ? doc.anc.columns.map((c) => c.name) : [],
    selected, describeNode,
    collapsedOrder: fig && !fig.error && fig.geom ? fig.geom.tips.filter((t) => t.collapsed).map((t) => t.id) : [],
    nameForNode: (id) => {
      if (id == null || !doc?.tree) return "";
      const n = findById(doc.tree, id); if (!n) return "";
      if (isTip(n)) return n.name.replace(/_/g, " ");
      return commonGenus(descendantTips(n).map((t) => t.name)) || "";
    },
  }), [doc, selected, fig]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ render
  // hit targets (nodes, tip labels, silhouettes): memoised so panning only changes the viewBox
  const H = useRef({}); H.current = { clickNode, startDrag, moveDrag, endDrag, setHover };
  const hitLayer = useMemo(() => {
    if (!fig || fig.error || !fig.nodeMeta) return null;
    const h = H.current;
    return (
      <>
        {(fig.silhouettes || []).map((sm) => (
          <rect key={sm.id} x={sm.box[0]} y={sm.box[1]} width={sm.box[2]} height={sm.box[3]}
            className={"ps-hit-sil" + (activeLayer === sm.id ? " sel" : "")}
            onPointerDown={(e) => H.current.startDrag(e, sm)} onPointerMove={(e) => H.current.moveDrag(e)} onPointerUp={() => H.current.endDrag()} onPointerCancel={() => H.current.endDrag()}
            onClick={(e) => e.stopPropagation()}><title>Drag to move</title></rect>
        ))}
        {overlay.edges.map(([a, b], i) => <path key={"e" + i} className="ps-hit-path" d={edgePath(a, b)} />)}
        {overlay.marks.map(([id, cls]) => { const m = fig.nodeMeta.get(id); return m ? <circle key={cls + id} className={cls} cx={m.xy[0]} cy={m.xy[1]} r={7 / z} /> : null; })}
        {[...fig.nodeMeta.entries()].filter(([, m]) => m.labelPoly).map(([id, m]) => (
          <polygon key={"l" + id} points={m.labelPoly.map((q) => q.join(",")).join(" ")} className={"ps-hit-label" + (id === selected ? " sel" : "")}
            onMouseEnter={() => h.setHover(id)} onMouseLeave={() => H.current.setHover(null)}
            onClick={(e) => { e.stopPropagation(); H.current.clickNode(id, e); }} />
        ))}
        {[...fig.nodeMeta.entries()].map(([id, m]) => (
          <circle key={id} cx={m.xy[0]} cy={m.xy[1]} r={6 / z}
            className={"ps-hit-node" + (id === selected ? " sel" : "") + (m.tip ? " tip" : "")}
            onMouseEnter={() => H.current.setHover(id)} onMouseLeave={() => H.current.setHover(null)}
            onClick={(e) => { e.stopPropagation(); H.current.clickNode(id, e); }} />
        ))}
      </>
    );
  }, [fig, z, selected, activeLayer, overlay]); // eslint-disable-line react-hooks/exhaustive-deps

  async function startTour() {
    localStorage.setItem("phyloscope2-seen-news", "1"); setModal(null); setMenu(null);
    if (!doc) await loadExample(EXAMPLES[0]);
    setTour(0);
  }
  const closeNews = () => { localStorage.setItem("phyloscope2-seen-news", "1"); setModal(null); };
  const news = modal === "news" && <WhatsNewModal build={BUILD} onClose={closeNews} onTour={startTour} />;
  if (!doc) return (
    <>
      <Welcome onTour={startTour} onExample={loadExample} onOpen={() => pickFile(".nwk,.tre,.tree,.nex,.nexus,.nxs,.txt", loadTreeText)} onPaste={() => setShowPaste(true)} showPaste={showPaste} setShowPaste={setShowPaste} loadTreeText={loadTreeText} msg={msg} onProject={openProject} />
      {news}
    </>
  );

  const spec = doc.spec;
  return (
    <div className="ps-app" onClick={() => setMenu(null)}>
      <header className="ps-top" onClick={(e) => e.stopPropagation()}>
        <div className="ps-brand"><img src={BASE + "favicon.svg"} alt="" /><span>phyloScope</span><em title={"Build " + BUILD}>2.0</em></div>
        <div className="ps-toolbar">
          <Menu label="Tree" open={menu === "tree"} onToggle={() => setMenu(menu === "tree" ? null : "tree")}>
            <button onClick={() => { setMenu(null); pickFile(".nwk,.tre,.tree,.nex,.nexus,.nxs,.txt", loadTreeText); }}>Open tree file…</button>
            <button onClick={() => { setMenu(null); setShowPaste(true); }}>Paste Newick / NEXUS…</button>
            <hr />
            <button onClick={() => { setMenu(null); treeEdit((t) => ladderize(t, true)); }}>Ladderize (small clades up)</button>
            <button onClick={() => { setMenu(null); treeEdit((t) => ladderize(t, false)); }}>Ladderize (large clades up)</button>
            <button onClick={() => { setMenu(null); treeEdit((t) => midpointRoot(t), false); }}>Midpoint root</button>
            <hr />
            <button onClick={() => exportNewick(false)}>Save tree as Newick</button>
            {hasNotes && <button onClick={() => exportNewick(true)}>Save tree as Newick with notes</button>}
            <button onClick={() => { setMenu(null); setModal("source"); }}>Newick source…</button>
            <hr />
            <button onClick={() => { setMenu(null); setModal("ltt"); }}>Lineages through time…</button>
            <hr />
            <button onClick={() => { setMenu(null); setModal("groups"); }}>Clades from a data column…</button>
          </Menu>
          <button className="ps-btn" onClick={() => pickFile(".csv,.tsv,.txt", loadTableText)}>Load data</button>
          <Menu label="Examples" open={menu === "ex"} onToggle={() => setMenu(menu === "ex" ? null : "ex")}>
            {EXAMPLES.map((ex) => <button key={ex.id} onClick={() => loadExample(ex)}>{ex.name}</button>)}
          </Menu>
          <span className="ps-sep" />
          <button className="ps-btn" disabled={!st.past.length} onClick={() => dispatch({ type: "undo" })} title="Undo (Ctrl/⌘ Z)"><Undo2 className="ps-ico" />Undo</button>
          <button className="ps-btn" disabled={!st.future.length} onClick={() => dispatch({ type: "redo" })} title="Redo (Ctrl/⌘ Shift Z)"><Redo2 className="ps-ico" />Redo</button>
          <span className="ps-sep" />
          <Menu label="Project" open={menu === "proj"} onToggle={() => setMenu(menu === "proj" ? null : "proj")}>
            <button onClick={() => { setMenu(null); saveProject(); }}>Save project file</button>
            <button onClick={() => { setMenu(null); openProject(); }}>Open project file…</button>
            <hr />
            <button onClick={() => { setMenu(null); if (confirm("Start over? Unsaved changes to this figure will be lost.")) { localStorage.removeItem(STORE_KEY); dispatch({ type: "reset", doc: null }); } }}>New figure</button>
          </Menu>
          <Menu label="Export" tour="export" primary open={menu === "exp"} onToggle={() => setMenu(menu === "exp" ? null : "exp")} disabled={!fig || fig.error}>
            <button onClick={exportSVG}>SVG<small>Vector, editable in Illustrator and Inkscape</small></button>
            <button onClick={exportPDF}>PDF<small>Vector, with live text</small></button>
            <hr />
            <button onClick={() => exportPNG(300)}>PNG 300 dpi</button>
            <button onClick={() => exportPNG(600)}>PNG 600 dpi</button>
            <hr />
            <button onClick={exportR}>R code<small>Redraws this figure with ggtree</small></button>
          </Menu>
        </div>
        <span className="ps-links">
          <button type="button" className="ps-link" onClick={startTour}>Tour</button>
          <button type="button" className="ps-link" onClick={() => setModal("news")}>What's new</button>
          <button type="button" className="ps-link" onClick={() => setModal("cite")}>Cite</button>
          <button type="button" className="ps-link" onClick={() => setModal("feedback")}>Feedback</button>
          <a className="ps-classic" href="?classic">Classic viewer</a>
        </span>
      </header>

      <div className="ps-main">
        <aside className="ps-left" onClick={(e) => e.stopPropagation()}>
          <nav className="ps-tabs">
            {[["figure", "Figure"], ["layers", "Layers"], ["data", "Data"]].map(([k, l]) => (
              <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
            ))}
          </nav>
          <div className="ps-panel">
            {tab === "figure" && <FigurePanel spec={spec} setSpec={setSpec} ctx={ctx} />}
            {tab === "layers" && <LayersPanel spec={spec} setSpec={setSpec} active={activeLayer} setActive={setActiveLayer} addLayer={addLayer} ctx={ctx} />}
            {tab === "data" && <DataPanel doc={doc} setDoc={setDoc} fig={fig} onLoadAnc={() => pickFile(".csv,.tsv,.txt", loadAncText)} onAddLayer={addLayer} onLoad={() => pickFile(".csv,.tsv,.txt", loadTableText)} clearAsr={() => asrCache.current.clear()} onEdit={() => setModal("table")} />}
          </div>
        </aside>

        <section className={"ps-canvas" + (panning ? " panning" : "")} ref={canvasRef} onClick={() => { setSelected(null); setMulti(new Set()); }}
          onClickCapture={swallowClickAfterPan} onPointerDown={onPanDown} onPointerMove={onPanMove} onPointerUp={onPanUp} onPointerCancel={onPanUp}>
          {focusId != null && <button type="button" className="ps-btn ps-focus-back" onClick={(e) => { e.stopPropagation(); setFocusId(null); }}><ArrowLeft className="ps-ico" />Full tree</button>}
          {fig?.error && <div className="ps-error">Couldn't draw the figure: {fig.error}</div>}
          {fig && !fig.error && (
            <div className="ps-page">
              <svg className="ps-paper" width={canvasSize.w} height={canvasSize.h} viewBox={viewBox} preserveAspectRatio="xMinYMin meet" aria-hidden="true">
                <rect x={0} y={0} width={fig.width} height={fig.height} />
              </svg>
              <div className="ps-svg" ref={drawRef} />
              <svg className="ps-hit" width={canvasSize.w} height={canvasSize.h} viewBox={viewBox} preserveAspectRatio="xMinYMin meet">
                {hitLayer}
              </svg>
              {hover != null && fig.nodeMeta.get(hover) && (
                <div className="ps-tip" style={{ left: (fig.nodeMeta.get(hover).xy[0] - v.ox) * z + 10, top: (fig.nodeMeta.get(hover).xy[1] - v.oy) * z - 10 }}>{describeNode(hover)}</div>
              )}
            </div>
          )}
          <div className="ps-zoom" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => zoomTo(z / 1.5)} title="Zoom out"><Minus className="ps-ico" /></button>
            <span>{Math.round(z * 100 * (96 / 72))}%</span>
            <button onClick={() => zoomTo(z * 1.5)} title="Zoom in"><Plus className="ps-ico" /></button>
            <button onClick={() => setView(null)}>Fit</button>
            <button onClick={() => zoomTo(1)} title="Show at physical size">1:1</button>
            {fig && !fig.error && <span className="ps-size" title="Size of the figure as it will print">{(fig.width / 72 * 25.4).toFixed(0)} × {(fig.height / 72 * 25.4).toFixed(0)} mm</span>}
          </div>
          {msg && <div className={"ps-toast " + msg.kind}>{msg.text}</div>}
        </section>

        <aside className="ps-right" onClick={(e) => e.stopPropagation()}>
          <SearchBox tree={doc.tree} query={query} setQuery={setQuery} onPick={(id, e) => clickNode(id, e)} />
          {multi.size > 0 ? (
            <MultiPanel tree={doc.tree} multi={multi} setMulti={setMulti} setSelected={setSelected} treeEdit={treeEdit} onClose={() => setMulti(new Set())} />
          ) : selNode ? (
            <NodePanel key={selNode.id} node={selNode} doc={doc} spec={spec} setSpec={setSpec} addLayer={addLayer} treeEdit={treeEdit} guessName={guessName}
              setSelected={setSelected} describe={describeNode} focus={() => setFocusId(selNode.id)} />
          ) : (
            <div className="ps-help">
              <h3>Edit by clicking</h3>
              <p>Click any node or tip on the figure to highlight, label, collapse, rotate or reroot it.</p>
              <p><b>⇧+click</b> a second node to select the clade that joins them. <b>⌘/Ctrl+click</b> to build a group and see its phylogenetic diversity.</p>
              <p>Add labels, symbols, data tracks and time scales in <b>Layers</b>. Load a CSV with tip names in the first column in <b>Data</b>.</p>
              <p>Set the figure width in millimetres and fonts in points in <b>Figure</b>; exports come out at that size.</p>
              <p className="ps-dim">Ctrl/⌘ + scroll (or pinch) to zoom; drag with the left button to move around. Your work is kept in this browser; use Project → Save to keep a file.</p>
            </div>
          )}
        </aside>
      </div>

      {modal === "groups" && <GroupsModal tree={doc.tree} rowOf={joinTipData(doc.tree, doc.table).map} columns={doc.table ? doc.table.columns.filter((c) => c.type === "discrete").map((c) => c.name) : []} onApply={applyGroups} onClose={() => setModal(null)} />}
      {modal === "ltt" && <LTTModal tree={fig && !fig.error && focusId != null ? findById(doc.tree, focusId) : doc.tree} onClose={() => setModal(null)} />}
      {modal === "source" && <SourceModal tree={doc.tree} notes={doc.spec.notes?.items} onClose={() => setModal(null)} onApply={(t) => { setModal(null); loadTreeText(t, doc.name); }} />}
      {modal === "cite" && <CiteModal layers={doc.spec.layers} onClose={() => setModal(null)} />}
      {tour != null && <Tour step={tour} setStep={setTour} setTab={setTab} onClose={() => setTour(null)} onCite={() => { setTour(null); setModal("cite"); }} />}
      {modal === "feedback" && <FeedbackModal onClose={() => setModal(null)} />}
      {news}
      {modal === "table" && doc.table && <DataTableModal table={doc.table} tree={doc.tree} onClose={() => setModal(null)}
        onChange={(t, co) => { asrCache.current.clear(); setDoc((d) => ({ ...d, table: { ...t, columns: t.columns.map((c) => (c.name === t.key ? c : { ...c, type: detectType(t.rows.map((r) => r[c.name])) })) } }), co); }} />}
      {showPaste && <PasteDialog onClose={() => setShowPaste(false)} onLoad={(t) => { setShowPaste(false); loadTreeText(t, "pasted tree"); }} />}
      {trees && (
        <div className="ps-modal-bg" onClick={() => setTrees(null)}>
          <div className="ps-modal" onClick={(e) => e.stopPropagation()}>
            <h3>{trees.list.length} trees in {trees.name}</h3>
            <p>Showing the first. Pick another:</p>
            <div className="ps-tree-list">{trees.list.map((t, i) => <button key={i} onClick={() => { applyTree(t.tree, trees.name); setTrees(null); }}>{t.name}</button>)}</div>
            <button className="ps-btn" onClick={() => setTrees(null)}>Keep the first</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------ pieces
function Menu({ label, open, onToggle, children, primary, disabled, tour }) {
  return (
    <span className="ps-menu" data-tour={tour}>
      <button className={"ps-btn" + (primary ? " primary" : "")} disabled={disabled} onClick={(e) => { e.stopPropagation(); onToggle(); }}>{label}<ChevronDown className="ps-ico" /></button>
      {open && <div className="ps-menu-pop" onClick={(e) => e.stopPropagation()}>{children}</div>}
    </span>
  );
}

function PasteDialog({ onClose, onLoad }) {
  const [t, setT] = useState("");
  return (
    <div className="ps-modal-bg" onClick={onClose}>
      <div className="ps-modal" onClick={(e) => e.stopPropagation()}>
        <h3>Paste a tree</h3>
        <textarea autoFocus value={t} onChange={(e) => setT(e.target.value)} placeholder="((A:1,B:1)90:2,C:3); or a whole NEXUS file" />
        <div className="ps-modal-actions"><button className="ps-btn" onClick={onClose}>Cancel</button><button className="ps-btn primary" disabled={!t.trim()} onClick={() => onLoad(t)}>Load</button></div>
      </div>
    </div>
  );
}

function Welcome({ onTour, onExample, onOpen, onPaste, showPaste, setShowPaste, loadTreeText, msg, onProject }) {
  return (
    <div className="ps-welcome">
      <div className="ps-welcome-card">
        <div className="ps-brand big"><img src={BASE + "favicon.svg"} alt="" /><span>phyloScope</span><em>2.0</em></div>
        <p className="ps-lede">Publication-quality phylogeny figures in your browser: a point-and-click route to the figures you would make with ggtree in R. Exports editable SVG and PDF, or the ggtree code itself.</p>
        <div className="ps-welcome-actions">
          <button className="ps-btn primary" onClick={onOpen}>Open a tree file</button>
          <button className="ps-btn" onClick={onPaste}>Paste Newick / NEXUS</button>
          <button className="ps-btn" onClick={onProject}>Open a project</button>
          <button className="ps-btn ps-tour-btn" onClick={onTour}><Compass className="ps-ico" />Take a tour</button>
        </div>
        <h4>Or start from an example</h4>
        <div className="ps-examples">{EXAMPLES.map((ex) => <button key={ex.id} onClick={() => onExample(ex)}><img src={BASE + "examples/thumbs/" + ex.id + ".webp"} alt="" loading="lazy" /><span>{ex.name}</span></button>)}</div>
        <p className="ps-dim">Nothing is uploaded: trees and data stay in this browser. <a href="?classic">Classic viewer</a></p>
        {msg && <div className={"ps-toast static " + msg.kind}>{msg.text}</div>}
      </div>
      {showPaste && <PasteDialog onClose={() => setShowPaste(false)} onLoad={(t) => { setShowPaste(false); loadTreeText(t, "pasted tree"); }} />}
    </div>
  );
}

function FigurePanel({ spec, setSpec, ctx }) {
  const set = (path, v) => setSpec((s) => {
    const n = structuredClone(s); let o = n; const ks = path.split(".");
    ks.slice(0, -1).forEach((k) => { o = o[k]; }); o[ks[ks.length - 1]] = v; return n;
  }, path);
  const lay = spec.layout; const br = spec.branches;
  const polar = lay.type === "circular" || lay.type === "fan";
  const unrooted = lay.type === "unrooted" || lay.type === "daylight";
  return (
    <div>
      <Section title="Page">
        <Row label="Width (mm)" hint="85 mm ≈ single column, 180 mm ≈ double column"><Num value={spec.page.widthMM} onChange={(v) => set("page.widthMM", v || 180)} step={1} min={40} max={260} /></Row>
        <div className="ps-presets">{[[85, "1 col"], [120, "1.5 col"], [180, "2 col"]].map(([w, l]) => <button key={w} className="ps-mini" onClick={() => set("page.widthMM", w)}>{l}</button>)}</div>
        <Row label="Height (mm)"><Num value={spec.page.heightMM} onChange={(v) => set("page.heightMM", v)} placeholder="auto" step={1} min={30} max={300} /></Row>
        <Row label="Margin (pt)"><Num value={spec.page.margin} onChange={(v) => set("page.margin", v ?? 0)} min={0} max={40} step={0.5} /></Row>
        <Row label="Background"><Color value={spec.page.background} onChange={(v) => set("page.background", v)} allowNone /></Row>
        <Row label="Font"><Select value={spec.font.family} onChange={(v) => set("font.family", v)} options={["Helvetica", "Times", "Courier"]} /></Row>
        <Row label="Base font size (pt)"><Num value={spec.font.size} onChange={(v) => set("font.size", v || 7)} step={0.5} min={4} max={14} /></Row>
      </Section>
      <Section title="Layout">
        <div className="ps-layout-grid">
          {[["rectangular", "Rectangular"], ["roundrect", "Rounded"], ["slanted", "Slanted"], ["curved", "Curved"], ["ellipse", "Elliptic"], ["circular", "Circular"], ["fan", "Fan"], ["unrooted", "Unrooted"], ["daylight", "Daylight"]].map(([k, l]) => (
            <button key={k} className={lay.type === k ? "on" : ""} onClick={() => set("layout.type", k)}><LayoutIcon type={k} />{l}</button>
          ))}
        </div>
        {!polar && !unrooted && <Row label="Root on the"><Select value={lay.direction} onChange={(v) => set("layout.direction", v)} options={[["right", "Left (tips right)"], ["left", "Right (tips left)"], ["down", "Top (tips down)"], ["up", "Bottom (tips up)"]]} /></Row>}
        <Row label="Branch lengths"><Select value={lay.branchLengths} onChange={(v) => set("layout.branchLengths", v)} options={[["lengths", "Use branch lengths"], ["cladogram", "Cladogram (tips aligned)"]]} /></Row>
        {lay.type === "fan" && <Row label="Opening (°)"><Num value={lay.openAngle} onChange={(v) => set("layout.openAngle", v ?? 0)} step={1} min={0} max={340} /></Row>}
        {polar && <Row label="Rotation (°)"><Num value={lay.rotation} onChange={(v) => set("layout.rotation", v ?? 0)} step={1} min={-180} max={180} /></Row>}
        {polar && <Row label="Empty centre (0–0.8)"><Num value={lay.innerRadius} onChange={(v) => set("layout.innerRadius", Math.max(0, Math.min(0.8, v ?? 0)))} step={0.01} min={0} max={0.8} /></Row>}
        {lay.type === "roundrect" && <Row label="Corner rounding (0–1)" hint="0 = square corners, 1 = each corner as round as its branch allows"><Num value={lay.rounding ?? 0.5} onChange={(v) => set("layout.rounding", Math.max(0, Math.min(1, v ?? 0)))} step={0.01} min={0} max={1} /></Row>}
        {lay.type === "curved" && <Row label="Curve length" hint="How far along each branch the curve runs, relative to the gap between parent and child"><Num value={lay.curveLength ?? 1} onChange={(v) => set("layout.curveLength", Math.max(0.1, v ?? 1))} step={0.05} min={0.2} max={4} /></Row>}
        {lay.type === "daylight" && <Row label="Daylight passes"><Num value={lay.daylight} onChange={(v) => set("layout.daylight", v ?? 0)} min={0} max={10} step={1} /></Row>}
        {!polar && !unrooted && <Row label="Tip spacing (pt)"><Num value={lay.tipSpacing} onChange={(v) => set("layout.tipSpacing", v)} placeholder="auto" step={0.25} min={1} max={30} /></Row>}
        <Row label="Draw root edge"><Bool value={lay.rootEdge} onChange={(v) => set("layout.rootEdge", v)} /></Row>
        <Row label="Collapsed clade height" hint="By species count: each triangle is as tall as the number of species it holds"><Select value={lay.collapseSize || "fixed"} onChange={(v) => set("layout.collapseSize", v)} options={[["fixed", "Same for every clade"], ["species", "By species count"]]} /></Row>
        {(lay.collapseSize || "fixed") === "fixed"
          ? <Row label="Collapsed clade size (tips)"><Num value={lay.collapseSlots} onChange={(v) => set("layout.collapseSlots", v || 2)} step={0.5} min={1} max={10} /></Row>
          : <Row label="Tip slots per species" hint="1 = as tall as the uncollapsed clade; smaller values shrink big clades"><Num value={lay.collapsePerSpecies ?? 1} onChange={(v) => set("layout.collapsePerSpecies", Math.max(0.001, v ?? 1))} step={0.01} min={0.01} max={2} /></Row>}
        <Row label="Triangle shape" hint="Where the far edge sits: the deepest tip, the shallowest tip, or slanted between them"><Select value={lay.collapseShape || "max"} onChange={(v) => set("layout.collapseShape", v)} options={[["max", "To the deepest tip"], ["min", "To the shallowest tip"], ["mixed", "Slanted (shallowest to deepest)"]]} /></Row>
      </Section>
      <Section title="Branches">
        <Row label="Width (pt)"><Num value={br.width} onChange={(v) => set("branches.width", v ?? 0.5)} step={0.05} min={0.1} max={4} /></Row>
        <Row label="Colour"><Color value={br.color} onChange={(v) => set("branches.color", v)} /></Row>
        <Row label="Line ends"><Select value={br.lineCap} onChange={(v) => set("branches.lineCap", v)} options={["butt", "round", "square"]} /></Row>
        <Row label="Colour branches by"><Select value={br.colorMode} onChange={(v) => set("branches.colorMode", v)} options={[["single", "Nothing (single colour)"], ["asr", "Reconstructed trait"], ["annotation", "Node annotation"]]} /></Row>
        {br.colorMode === "asr" && <Row label="Trait"><Select value={br.colorColumn} onChange={(v) => set("branches.colorColumn", v)} options={[["", "—"], ...ctx.columns.map((c) => [c.name, c.name])]} /></Row>}
        {br.colorMode === "asr" && ctx.columns.find((c) => c.name === br.colorColumn)?.type === "discrete" && <Row label="Discrete style"><Select value={br.discreteStyle} onChange={(v) => set("branches.discreteStyle", v)} options={[["child", "State at descendant node"], ["split", "Change at branch midpoint"]]} /></Row>}
        {br.colorMode === "annotation" && <Row label="Annotation"><Select value={br.colorAnnotation} onChange={(v) => set("branches.colorAnnotation", v)} options={[["", "—"], ...ctx.annotationKeys.map((k) => [k, k])]} /></Row>}
        <Row label="Dash low-support branches"><Bool value={br.lowSupport.enabled} onChange={(v) => set("branches.lowSupport.enabled", v)} /></Row>
        {br.lowSupport.enabled && <Row label="Support below"><Num value={br.lowSupport.threshold} onChange={(v) => set("branches.lowSupport.threshold", v ?? 0.7)} step={0.01} min={0} max={1} /></Row>}
        {br.lowSupport.enabled && <Row label="Support from"><Select value={br.lowSupport.key} onChange={(v) => set("branches.lowSupport.key", v)} options={[["auto", "Automatic"], ["label", "Internal node labels"], ...ctx.annotationKeys.map((k) => [k, k])]} /></Row>}
        {br.colorMode === "asr" && <p className="ps-note">Ancestral states are estimated in the browser: maximum likelihood under Brownian motion for numeric traits, and marginal probabilities under an equal-rates Mk model for categories.</p>}
      </Section>
      <PaletteSection spec={spec} setSpec={setSpec} ctx={ctx} />
      <Section title="Legend">
        <Row label="Show legends"><Bool value={spec.legend.show} onChange={(v) => set("legend.show", v)} /></Row>
        <Row label="Position"><Select value={spec.legend.position} onChange={(v) => set("legend.position", v)} options={[["right", "Right"], ["bottom", "Bottom"]]} /></Row>
        <Row label="Font size (pt)"><Num value={spec.legend.fontSize} onChange={(v) => set("legend.fontSize", v)} placeholder="figure default" step={0.5} min={4} max={14} /></Row>
      </Section>
    </div>
  );
}

// Your own colour schemes, from pasted hex codes, applied in one click to clades or used for categories
function PaletteSection({ spec, setSpec, ctx }) {
  const [draft, setDraft] = useState("");
  const [name, setName] = useState("");
  const [msg, setMsg] = useState("");
  const parsed = parseHexList(draft);
  const pals = spec.palettes || [];
  const sw = (colors) => <span className="ps-swatches">{colors.map((c, i) => <i key={i} style={{ background: c }} title={c} />)}</span>;
  const save = () => {
    if (!parsed.length) return;
    const nm = name.trim() || `Scheme ${pals.length + 1}`;
    setSpec((s) => ({ ...s, palettes: [...(s.palettes || []).filter((p) => p.name !== nm), { name: nm, colors: parsed }] }));
    setDraft(""); setName(""); setMsg(`Saved “${nm}”.`);
  };
  const apply = (p, what) => {
    const col = (i) => p.colors[i % p.colors.length];
    let n = 0;
    setSpec((s) => {
      if (what === "triangles") {
        const ids = [...ctx.collapsedOrder, ...Object.keys(s.collapsed || {}).map(Number).filter((id) => !ctx.collapsedOrder.includes(id))];
        const c = { ...s.collapsed }; ids.forEach((id, i) => { if (c[id]) { c[id] = { ...c[id], fill: col(i) }; n++; } });
        return { ...s, collapsed: c };
      }
      if (what === "categories") return { ...s, defaultPalette: s.defaultPalette === p.name ? null : p.name };
      const key = { highlights: "highlight", labels: "cladeLabel", silhouettes: "silhouette" }[what];
      let i = 0;
      return { ...s, layers: s.layers.map((l) => {
        if (l.type !== key) return l;
        const c = col(i++); n++;
        return key === "highlight" ? { ...l, fill: c } : key === "cladeLabel" ? { ...l, color: c } : { ...l, fill: c };
      }) };
    });
    setMsg(what === "categories" ? "" : `Coloured ${what} with “${p.name}”.`);
    void n;
  };
  return (
    <Section title="Colour schemes" open={pals.length > 0}>
      <p className="ps-note">Paste hex codes in any form: “#E69F00, #56B4E9”, one per line, or a coolors.co link. Colours are used in order and repeat when there are more items than colours.</p>
      <textarea className="ps-input ps-textarea" rows={3} placeholder="#264653 #2A9D8F #E9C46A #F4A261 #E76F51" value={draft} onChange={(e) => setDraft(e.target.value)} />
      {parsed.length > 0 && <div className="ps-pal-preview">{sw(parsed)}<span className="ps-dim">{parsed.length} colours</span></div>}
      <div className="ps-actions row">
        <input className="ps-input" placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} style={{ flex: 1 }} />
        <button className="ps-btn primary" disabled={!parsed.length} onClick={save}>Save scheme</button>
      </div>
      {msg && <p className="ps-dim">{msg}</p>}
      {pals.map((p) => (
        <div className="ps-pal" key={p.name}>
          <div className="ps-pal-head"><strong>{p.name}</strong>{sw(p.colors)}
            <button className="ps-x" title="Delete this scheme" onClick={() => setSpec((s) => ({ ...s, palettes: (s.palettes || []).filter((q) => q.name !== p.name), defaultPalette: s.defaultPalette === p.name ? null : s.defaultPalette }))}><X className="ps-ico" /></button>
          </div>
          <div className="ps-pal-btns">
            <span className="ps-dim">Colour:</span>
            <button className="ps-mini" disabled={!Object.keys(spec.collapsed || {}).length} onClick={() => apply(p, "triangles")}>Triangles</button>
            <button className="ps-mini" disabled={!spec.layers.some((l) => l.type === "highlight")} onClick={() => apply(p, "highlights")}>Highlights</button>
            <button className="ps-mini" disabled={!spec.layers.some((l) => l.type === "cladeLabel")} onClick={() => apply(p, "labels")}>Clade labels</button>
            <button className="ps-mini" disabled={!spec.layers.some((l) => l.type === "silhouette")} onClick={() => apply(p, "silhouettes")}>Silhouettes</button>
          </div>
          <label className="ps-check"><input type="checkbox" checked={spec.defaultPalette === p.name} onChange={() => apply(p, "categories")} /> Use for every categorical trait that has no palette of its own</label>
        </div>
      ))}
    </Section>
  );
}

function LayoutIcon({ type }) {
  const p = {
    rectangular: "M2 12H6M6 5V19M6 5H20M6 19H14M14 15V23M14 15H22M14 23H22",
    roundrect: "M2 12H4Q6 12 6 10V7Q6 5 8 5H20M6 14V17Q6 19 8 19H14M14 17V21Q14 23 16 23H22M14 17Q14 15 16 15H22",
    slanted: "M2 12L20 5M2 12L14 19L22 15M14 19L22 23",
    curved: "M2 12C8 12 6 5 12 5H20M2 12C8 12 6 19 12 19C15 19 13 15 16 15H22M12 19C15 19 13 23 16 23H22",
    ellipse: "M2 12C2 8 9 5 20 5M2 12C2 16 7 19 14 19M14 19C14 17 17 15 22 15M14 19C14 21 17 23 22 23",
    circular: "M12 13A6 6 0 1 1 11.9 13M12 13L12 3M12 13L20 18M12 13L4 18",
    fan: "M4 20L12 10L20 20M12 10L12 2",
    unrooted: "M12 12L4 5M12 12L20 5M12 12L12 22M12 12L18 17",
    daylight: "M12 12L3 8M12 12L21 8M12 12L8 21M12 12L16 21M12 12L12 3",
  }[type];
  return <svg viewBox="0 0 24 26" className="ps-licon"><path d={p} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
}

function LayersPanel({ spec, setSpec, active, setActive, addLayer, ctx }) {
  const [adding, setAdding] = useState(false);
  const layers = spec.layers;
  const setLayer = (l) => setSpec((s) => ({ ...s, layers: s.layers.map((x) => (x.id === l.id ? l : x)) }), "layer:" + l.id);
  const move = (id, d) => setSpec((s) => {
    const i = s.layers.findIndex((x) => x.id === id); const j = i + d;
    if (j < 0 || j >= s.layers.length) return s;
    const ls = [...s.layers]; [ls[i], ls[j]] = [ls[j], ls[i]]; return { ...s, layers: ls };
  });
  const remove = (id) => setSpec((s) => ({ ...s, layers: s.layers.filter((x) => x.id !== id) }));
  const dup = (l) => { const c = { ...structuredClone(l), id: makeLayer(l.type).id }; setSpec((s) => ({ ...s, layers: [...s.layers, c] })); setActive(c.id); };
  const title = (l) => {
    const base = LAYER_TYPES[l.type]?.name || l.type;
    if (l.type === "cladeLabel" || l.type === "highlight") return `${base}: ${l.text || l.label || ctx.describeNode(l.nodeId)}`;
    if (l.type === "heatmap") return `${base}: ${(l.columns || []).join(", ") || "no columns"}`;
    if (l.type === "silhouette") return `${base}: ${l.image?.name || "not chosen yet"}`;
    if (l.type === "textBox") return `${base}: ${String(l.text || "").split("\n")[0].slice(0, 40)}`;
    if (l.column) return `${base}: ${l.column}`;
    return base;
  };
  return (
    <div>
      <div className="ps-add">
        <button className="ps-btn primary" onClick={() => setAdding(!adding)}><Plus className="ps-ico" />Add layer</button>
        {adding && (
          <div className="ps-add-pop">
            {LAYER_GROUPS.map(([g, types]) => (
              <div key={g}><div className="ps-add-group">{g}</div>
                {types.map((t) => <button key={t} onClick={() => { setAdding(false); addLayer(t, t === "highlight" || t === "cladeLabel" ? { nodeId: ctx.selected } : t === "silhouette" && ctx.selected != null ? { anchor: "attached", nodeId: ctx.selected, search: ctx.nameForNode(ctx.selected) } : {}); }}>{LAYER_TYPES[t].name}</button>)}
              </div>
            ))}
          </div>
        )}
      </div>
      {!layers.length && <p className="ps-note">No layers yet: the figure shows only branches.</p>}
      <ul className="ps-layers">
        {layers.map((l) => (
          <li key={l.id} className={(active === l.id ? "on " : "") + (l.visible ? "" : "off")}>
            <div className="ps-layer-head" onClick={() => setActive(active === l.id ? null : l.id)}>
              <input type="checkbox" checked={l.visible} title="Show / hide" onClick={(e) => e.stopPropagation()} onChange={(e) => setLayer({ ...l, visible: e.target.checked })} />
              <span className="ps-layer-title">{title(l)}</span>
              <span className="ps-layer-btns" onClick={(e) => e.stopPropagation()}>
                <button title="Move up" onClick={() => move(l.id, -1)}><ArrowUp className="ps-ico" /></button>
                <button title="Move down" onClick={() => move(l.id, 1)}><ArrowDown className="ps-ico" /></button>
                <button title="Duplicate" onClick={() => dup(l)}><Copy className="ps-ico" /></button>
                <button title="Delete" onClick={() => remove(l.id)}><X className="ps-ico" /></button>
              </span>
            </div>
            {active === l.id && <LayerInspector layer={l} onChange={setLayer} ctx={ctx} />}
          </li>
        ))}
      </ul>
      <p className="ps-note">Data tracks are drawn in list order, from the tree outwards.</p>
      <SilhouetteCredits layers={layers} />
    </div>
  );
}

function SilhouetteCredits({ layers }) {
  const [copied, setCopied] = useState(false);
  const c = silhouetteCredits(layers);
  if (!c.items.length) return null;
  return (
    <div className="ps-credits">
      <div className="ps-row-label"><b>Silhouette credits</b></div>
      <ul>{c.items.map((i) => <li key={i.uuid || i.name}>{i.line}{i.lic.nonCommercial ? " — non-commercial" : ""}</li>)}</ul>
      {c.sentence && (
        <>
          <p className="ps-dim">For your figure legend or acknowledgements:</p>
          <textarea readOnly value={c.sentence} rows={3} />
          <button type="button" className="ps-mini" onClick={() => { navigator.clipboard?.writeText(c.sentence); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : "Copy credits"}</button>
        </>
      )}
      {c.nonCommercial.length > 0 && <p className="ps-warn">{c.nonCommercial.length} silhouette{c.nonCommercial.length > 1 ? "s use" : " uses"} a non-commercial licence. Most journals count as commercial use, so pick another or ask the creator through PhyloPic.</p>}
      {c.shareAlike.length > 0 && <p className="ps-dim">ShareAlike licences ask that the figure be shared under the same licence.</p>}
    </div>
  );
}

function AncPanel({ doc, setDoc, onLoadAnc, onAddLayer }) {
  const a = doc.anc;
  return (
    <Section title="Ancestral states from a file">
      {!a ? (
        <>
          <p className="ps-note">Plot ancestral states you made elsewhere, such as ace(), fastAnc() or ancr() in R, or RevBayes. Use one row per node. The first column names the node: an ape node number (the row names R gives), a node label, or two tip names joined by “|”. Then give state probabilities (one column per state), a state, or a value, with optional lower and upper bounds.</p>
          <button className="ps-btn" onClick={onLoadAnc}>Load ancestral states</button>
        </>
      ) : (
        <>
          <div className="ps-data-head"><b>{a.name}</b><span className="ps-dim">{a.entries.length} nodes</span>
            <button className="ps-mini" onClick={onLoadAnc}>replace</button>
            <button className="ps-mini" onClick={() => setDoc((d) => ({ ...d, anc: null }))}>remove</button></div>
          <p className={a.unmatched.length ? "ps-warn" : "ps-ok"}>{a.entries.length} rows matched a node{a.unmatched.length ? `; ${a.unmatched.length} didn't (${a.unmatched.slice(0, 5).join(", ")}${a.unmatched.length > 5 ? " …" : ""})` : ""}.</p>
          {a.byNumber > 0 && <p className="ps-note">{a.byNumber} rows used ape node numbers, read against {a.usedOriginal ? "the tree as it was in your file" : "the tree as drawn now (load the tree file again if the numbers came from it)"}.</p>}
          <p className="ps-dim">Columns: {a.columns.map((c) => c.name + (a.probColumns.includes(c.name) ? " (probability)" : c.type === "continuous" ? " (number)" : " (state)")).join(", ")}</p>
          <div className="ps-actions row">
            {(a.probColumns.length >= 2 || a.columns.some((c) => c.type === "discrete")) && <button className="ps-btn" onClick={() => onAddLayer("pies", { source: "imported" })}>Show as pies</button>}
            {a.columns.some((c) => c.type === "continuous" && !a.probColumns.includes(c.name)) && <button className="ps-btn" onClick={() => { const v = a.columns.find((c) => c.type === "continuous" && !a.probColumns.includes(c.name)); const lo = a.columns.find((c) => /lo|lower|2\.5|min/i.test(c.name) && c.name !== v.name); const hi = a.columns.find((c) => /hi|upper|97\.5|max/i.test(c.name) && c.name !== v.name); onAddLayer("ancValues", { source: "imported", ancColumn: v.name, lowerColumn: lo?.name || null, upperColumn: hi?.name || null }); }}>Show values at nodes</button>}
          </div>
        </>
      )}
    </Section>
  );
}

function DataPanel({ doc, setDoc, fig, onLoad, clearAsr, onEdit, onLoadAnc, onAddLayer }) {
  const t = doc.table;
  const blank = () => {
    const rows = []; (function rec(n) { if (!n.children?.length) rows.push({ tip: n.name }); else n.children.forEach(rec); })(doc.tree);
    setDoc((d) => ({ ...d, table: { name: "data", key: "tip", columns: [{ name: "tip", type: "key" }], rows } }));
    onEdit();
  };
  if (!t) return (
    <div>
      <AncPanel doc={doc} setDoc={setDoc} onLoadAnc={onLoadAnc} onAddLayer={onAddLayer} />
      <p>Load a CSV or TSV with tip labels in the first column and one trait per column.</p>
      <div className="ps-actions row"><button className="ps-btn primary" onClick={onLoad}>Load data table</button><button className="ps-btn" onClick={blank}>Start a blank table</button></div>
      <p className="ps-note">Numbers become continuous scales; text becomes categories. Missing values can be blank or NA. Matching ignores case and treats spaces and underscores alike.</p>
    </div>
  );
  const stats = fig && !fig.error ? fig.stats : null;
  const setScale = (col, patch) => { clearAsr(); setDoc((d) => ({ ...d, spec: { ...d.spec, scales: { ...d.spec.scales, [col]: { ...(d.spec.scales[col] || {}), ...patch } } } }), "scale:" + col); };
  const setType = (col, type) => { clearAsr(); setDoc((d) => {
    const cols = d.table.columns.map((c) => (c.name === col ? { ...c, type } : c));
    const rows = d.table.rows.map((r) => ({ ...r, [col]: r[col] == null ? null : type === "continuous" ? (isNaN(Number(r[col])) ? null : Number(r[col])) : String(r[col]) }));
    return { ...d, table: { ...d.table, columns: cols, rows } };
  }); };
  const rename = (from, to) => {
    try { clearAsr(); setDoc((d) => renameColumn(d, from, to)); return null; }
    catch (e) { return e.message; }
  };
  return (
    <div>
      <div className="ps-data-head">
        <b>{t.name || "data"}</b>
        <span className="ps-dim">{t.rows.length} rows</span>
        <button className="ps-mini" onClick={onEdit}>edit table</button>
        <button className="ps-mini" onClick={onLoad}>replace</button>
        <button className="ps-mini" onClick={() => download((t.name || "data").replace(/\.[^.]+$/, "") + "-edited.csv", toCSV(t), "text/csv")}>save CSV</button>
        <button className="ps-mini" onClick={() => setDoc((d) => ({ ...d, table: null }))}>remove</button>
      </div>
      {stats && <p className={stats.matched < stats.total ? "ps-warn" : "ps-ok"}>{stats.matched} of {stats.total} tips matched a row.{stats.unmatched.length ? ` ${stats.unmatched.length} rows match no tip.` : ""}</p>}
      {stats?.unmatched?.length > 0 && <details className="ps-unmatched"><summary>Rows with no matching tip</summary>{stats.unmatched.slice(0, 50).join(", ")}{stats.unmatched.length > 50 ? " …" : ""}</details>}
      <AncPanel doc={doc} setDoc={setDoc} onLoadAnc={onLoadAnc} onAddLayer={onAddLayer} />
      {t.columns.filter((c) => c.type !== "key").map((c, i) => (
        <ColumnCard key={i} col={c} table={t} sc={doc.spec.scales[c.name] || {}} spec={doc.spec} setScale={(p) => setScale(c.name, p)} setType={(ty) => setType(c.name, ty)} rename={(to) => rename(c.name, to)} />
      ))}
    </div>
  );
}

function ColumnName({ name, rename }) {
  const [draft, setDraft] = useState(name);
  const [err, setErr] = useState(null);
  const commit = () => {
    if (draft.trim() === name) { setDraft(name); setErr(null); return; }
    const e = rename(draft);
    if (e) setErr(e); else setErr(null);
  };
  return (
    <>
      <Row label="Name" hint="Shown in legends, heatmap columns and axis titles. Everything that uses this column follows the new name.">
        <input className="ps-input" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { setDraft(name); setErr(null); } }} />
      </Row>
      {err && <p className="ps-warn">{err}</p>}
    </>
  );
}

// Display label for one category: the data value stays as it is; clear the box to go back to it
function LevelLabel({ value, label, onCommit }) {
  const [draft, setDraft] = useState(label || value);
  return (
    <input className="ps-input ps-level-name" value={draft} title={label ? `Data value: ${value}` : "Type a new label for figures and legends"}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (draft !== (label || value)) onCommit(draft); }}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setDraft(label || value); }} />
  );
}

function ColumnCard({ col, table, sc, spec, setScale, setType, rename }) {
  const vals = table.rows.map((r) => r[col.name]);
  const scale = makeColorScale(vals, col.type, scaleCfg(spec, col.name));
  const custom = (spec.palettes || []).map((p) => ["custom:" + p.name, p.name + " (yours)"]);
  const ramp = (x) => (scale.type === "continuous" ? scale.fn(scale.min + (scale.max - scale.min) * (sc.reverse ? 1 - x : x)) : "#000");
  // slider range for the colour-scale limits: the data range with some room either side
  const nums = vals.filter((v) => v != null && !isNaN(v)).map(Number);
  const dmin = nums.length ? Math.min(...nums) : 0, dmax = nums.length ? Math.max(...nums) : 1;
  const span = (dmax - dmin) || 1;
  const dataRange = { min: +(dmin - span / 2).toPrecision(3), max: +(dmax + span / 2).toPrecision(3), step: +Math.pow(10, Math.floor(Math.log10(span)) - 2).toPrecision(1) };
  return (
    <Section title={col.name} open={false} right={<span className="ps-dim">{col.type === "continuous" ? "numeric" : `${scale.levels.length} categories`}</span>}>
      <ColumnName key={col.name} name={col.name} rename={rename} />
      <Row label="Type"><Select value={col.type} onChange={setType} options={[["continuous", "Numeric (continuous)"], ["discrete", "Categories (discrete)"]]} /></Row>
      {col.type === "continuous" ? (
        <>
          <Row label="Palette"><Select value={sc.palette || "viridis"} onChange={(v) => setScale({ palette: v })} options={[...Object.keys(SEQUENTIAL), ...custom]} /></Row>
          <div className="ps-ramp" style={{ background: `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map((x) => (scale.log ? SEQUENTIAL.viridis(x) : ramp(x))).join(",")})` }} />
          <Row label="Reverse"><Bool value={sc.reverse} onChange={(v) => setScale({ reverse: v })} /></Row>
          <Row label="Log scale" hint="Colours and ancestral states use log10 values"><Bool value={sc.log} onChange={(v) => setScale({ log: v })} /></Row>
          <Row label="Min"><Num value={sc.min} onChange={(v) => setScale({ min: v })} placeholder={String(+Number(dmin).toPrecision(4))} {...dataRange} /></Row>
          <Row label="Max"><Num value={sc.max} onChange={(v) => setScale({ max: v })} placeholder={String(+Number(dmax).toPrecision(4))} {...dataRange} /></Row>
        </>
      ) : (
        <>
          <Row label="Palette"><Select value={sc.palette || (spec.defaultPalette ? "custom:" + spec.defaultPalette : "Okabe-Ito")} onChange={(v) => setScale({ palette: v, colors: {} })} options={[...Object.keys(QUALITATIVE), ...custom]} /></Row>
          {scale.levels.map((lv, i) => (
            <div className="ps-level" key={lv}>
              <Color value={scale.map[lv]} onChange={(v) => setScale({ colors: { ...(sc.colors || {}), [lv]: v } })} />
              <LevelLabel key={lv + "|" + (sc.labels?.[lv] ?? "")} value={lv} label={sc.labels?.[lv] ?? ""}
                onCommit={(txt) => { const L = { ...(sc.labels || {}) }; if (txt.trim() && txt.trim() !== lv) L[lv] = txt.trim(); else delete L[lv]; setScale({ labels: L }); }} />
              {sc.labels?.[lv] && <span className="ps-dim" title="Value in your data">{lv}</span>}
              <span className="ps-layer-btns">
                <button disabled={i === 0} onClick={() => { const L = [...scale.levels]; [L[i - 1], L[i]] = [L[i], L[i - 1]]; setScale({ levels: L }); }} title="Move up"><ArrowUp className="ps-ico" /></button>
                <button disabled={i === scale.levels.length - 1} onClick={() => { const L = [...scale.levels]; [L[i + 1], L[i]] = [L[i], L[i + 1]]; setScale({ levels: L }); }} title="Move down"><ArrowDown className="ps-ico" /></button>
              </span>
            </div>
          ))}
        </>
      )}
      <Row label="Missing data colour"><Color value={sc.na || "#D9D9D9"} onChange={(v) => setScale({ na: v })} /></Row>
    </Section>
  );
}

function NodePanel({ node, doc, spec, setSpec, addLayer, treeEdit, guessName, setSelected, describe, focus }) {
  const tip = isTip(node);
  const tips = tip ? [node] : descendantTips(node);
  const isCollapsed = spec.collapsed?.[node.id];
  const support = supportOf(node);
  const scale = spec.scaled?.[node.id] || 1;
  const anns = node.annotations ? Object.entries(node.annotations) : [];
  const [rename, setRename] = useState(node.name);
  return (
    <div className="ps-node">
      <h3>{tip ? "Tip" : "Clade"}</h3>
      <p className="ps-node-desc">{describe(node.id)}</p>
      <dl className="ps-dl">
        {node.length != null && <><dt>Branch length</dt><dd>{+node.length.toPrecision(4)}</dd></>}
        {support != null && <><dt>Support</dt><dd>{support}</dd></>}
        {!tip && <><dt>Tips in clade</dt><dd>{tips.length}</dd></>}
        {!tip && hasLengths(doc.tree) && <><dt>Node height</dt><dd>{+nodeHeight(node).toPrecision(5)}</dd></>}
        {!tip && hasLengths(doc.tree) && <><dt>Phylogenetic diversity</dt><dd>{+cladePD(node).toPrecision(5)}</dd></>}
        {!tip && hasLengths(doc.tree) && <><dt>PD incl. root path</dt><dd>{+(cladePD(node) + rootPath(doc.tree, node.id)).toPrecision(5)}</dd></>}
        {anns.slice(0, 6).map(([k, v]) => <div key={k} className="ps-dl-row"><dt>{k}</dt><dd>{Array.isArray(v) ? `${v.map((x) => +Number(x).toPrecision(4)).join(" – ")}` : String(v)}</dd></div>)}
      </dl>
      {tip ? (
        <>
          <Row label="Name"><Text value={rename} onChange={setRename} /></Row>
          <div className="ps-actions">
            <button className="ps-btn" disabled={rename === node.name || !rename} onClick={() => treeEdit((t) => { const c = structuredClone(t); findById(c, node.id).name = rename; return c; })}>Rename</button>
            <button className="ps-btn" onClick={() => addLayer("highlight", { nodeId: node.id, label: node.name })}>Highlight</button>
            <button className="ps-btn" onClick={() => addLayer("silhouette", { anchor: "attached", nodeId: node.id, place: "label", height: 12, search: node.name.replace(/_/g, " ") })}>Add silhouette</button>
            <button className="ps-btn danger" onClick={() => { treeEdit((t) => dropTips(t, [node.name]), false); }}>Drop tip</button>
          </div>
        </>
      ) : (
        <div className="ps-actions">
          <button className="ps-btn" onClick={() => addLayer("highlight", { nodeId: node.id, label: guessName(node) })}>Highlight clade</button>
          <button className="ps-btn" onClick={() => addLayer("highlight", { nodeId: node.id, style: "branches", fill: "#D55E00", label: guessName(node) })}>Colour branches</button>
          <button className="ps-btn" onClick={() => addLayer("cladeLabel", { nodeId: node.id, text: guessName(node), italic: guessName(node) !== "Clade" })}>Label clade</button>
          <button className="ps-btn" onClick={() => addLayer("silhouette", { anchor: "attached", nodeId: node.id, place: "aligned", search: guessName(node) === "Clade" ? "" : guessName(node) })}>Add silhouette</button>
          {isCollapsed
            ? <button className="ps-btn" onClick={() => setSpec((s) => { const c = { ...s.collapsed }; delete c[node.id]; return { ...s, collapsed: c }; })}>Expand</button>
            : <button className="ps-btn" onClick={() => setSpec((s) => ({ ...s, collapsed: { ...s.collapsed, [node.id]: { label: `${guessName(node) === "Clade" ? "Clade" : guessName(node)} (${tips.length})` } } }))}>Collapse</button>}
          {isCollapsed && <Row label="Collapsed label"><Text value={isCollapsed.label} onChange={(v) => setSpec((s) => ({ ...s, collapsed: { ...s.collapsed, [node.id]: { ...s.collapsed[node.id], label: v } } }), "coll:" + node.id)} /></Row>}
          {isCollapsed && <Row label="Species in clade" hint="Leave empty to use the tips in the tree. Set it when the tree samples only some species; used for the label and, with height by species count, the triangle size."><Num value={isCollapsed.species ?? null} placeholder={String(tips.length)} onChange={(v) => setSpec((s) => ({ ...s, collapsed: { ...s.collapsed, [node.id]: { ...s.collapsed[node.id], species: v > 0 ? v : undefined } } }), "colls:" + node.id)} step={1} min={1} max={Math.max(100, tips.length * 10)} /></Row>}
          {isCollapsed && <Row label="Triangle fill"><Color value={isCollapsed.fill || "#BDBDBD"} onChange={(v) => setSpec((s) => ({ ...s, collapsed: { ...s.collapsed, [node.id]: { ...s.collapsed[node.id], fill: v } } }), "collf:" + node.id)} /></Row>}
          <button className="ps-btn" onClick={() => treeEdit((t) => rotate(t, node.id))}>Rotate (swap children)</button>
          <button className="ps-btn" onClick={() => treeEdit((t) => reroot(t, node.id, 0.5), false)}>Reroot on this branch</button>
          <button className="ps-btn" onClick={focus} title="Show only this clade; the tree itself is unchanged">Focus on this clade</button>
          <button className="ps-btn" onClick={() => treeEdit((t) => extract(t, node.id), false)}>Keep only this clade</button>
          <button className="ps-btn danger" onClick={() => treeEdit((t) => dropTips(t, tips.map((x) => x.name)), false)}>Delete clade</button>
          <Row label="Scale clade spacing" hint="Make this clade take more or less vertical space"><Num value={scale} step={0.05} min={0.1} max={5} onChange={(v) => setSpec((s) => ({ ...s, scaled: { ...s.scaled, [node.id]: v || 1 } }), "scale:" + node.id)} /></Row>
        </div>
      )}
      <NoteEditor key={"note" + node.id} node={node} spec={spec} setSpec={setSpec} />
      {Object.keys(spec.notes?.items || {}).length > 0 && <Row label="Show notes on the figure"><Bool value={spec.notes?.show !== false} onChange={(v) => setSpec((s) => ({ ...s, notes: { ...(s.notes || { items: {} }), show: v } }))} /></Row>}
      <button className="ps-link" onClick={() => setSelected(null)}>Clear selection</button>
      {!tip && <p className="ps-dim">Reroot and “Keep only” change the tree itself; Undo reverses them.</p>}
      {doc.table && tip && <TipData doc={doc} name={node.name} />}
    </div>
  );
}

function TipData({ doc, name }) {
  const norm = (s) => String(s).trim().toLowerCase().replace(/[\s_]+/g, "_");
  const row = doc.table.rows.find((r) => norm(r[doc.table.key]) === norm(name));
  if (!row) return <p className="ps-warn">No data row for this tip.</p>;
  return <dl className="ps-dl">{doc.table.columns.filter((c) => c.type !== "key").map((c) => <div key={c.name} className="ps-dl-row"><dt>{c.name}</dt><dd>{row[c.name] == null ? "NA" : String(row[c.name])}</dd></div>)}</dl>;
}
