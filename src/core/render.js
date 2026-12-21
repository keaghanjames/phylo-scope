// Figure renderer: (tree, data, spec) -> scene graph of named groups, sized in points.
// The scene is serialised to SVG by svg.js (preview + export) and to PDF via svg2pdf.
import { computeLayout, unrootedLayout } from "./layout.js";
import { isTip, walk, supportOf, descendantTips, mrcaByNames, findById } from "./tree.js";
import { makeColorScale, fmt, hex, scaleCfg } from "./scales.js";
import { textWidth, FONTS } from "./metrics.js";
import { discreteASR, continuousASR } from "./asr.js";
import { GEO } from "./geo.js";
import { resolveAnc } from "./ancimport.js";
import * as d3 from "d3";

const PT_PER_MM = 72 / 25.4;
const DEG = Math.PI / 180;
const r2 = (v) => Math.round(v * 100) / 100;

// ---------------------------------------------------------------- scene helpers
function idFactory() {
  const used = new Set();
  return (name) => {
    let base = String(name).replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "group";
    if (/^[0-9-]/.test(base)) base = "g-" + base;
    let id = base, k = 2;
    while (used.has(id)) id = `${base}_${k++}`;
    used.add(id);
    return id;
  };
}
const el = (t, a = {}, c = null, text = null) => ({ t, a, c, text });

// ---------------------------------------------------------------- data join
export function joinTipData(tree, table) {
  const map = new Map();
  if (!table) return { map, matched: 0, total: 0, unmatched: [] };
  const norm = (s) => String(s).trim().toLowerCase().replace(/[\s_]+/g, "_").replace(/^['"]|['"]$/g, "");
  const byNorm = new Map();
  table.rows.forEach((r) => { const k = r[table.key]; if (k != null) byNorm.set(norm(k), r); });
  let total = 0; let matched = 0; const used = new Set();
  walk(tree, (n) => {
    if (!isTip(n)) return;
    total++;
    const r = byNorm.get(norm(n.name));
    if (r) { map.set(n.name, r); matched++; used.add(norm(n.name)); }
  });
  const unmatched = table.rows.map((r) => r[table.key]).filter((k) => k != null && !used.has(norm(k)));
  return { map, matched, total, unmatched };
}

function columnInfo(table, name) { return table?.columns.find((c) => c.name === name) || null; }

// ---------------------------------------------------------------- main
export function renderFigure({ tree, table, spec, asrCache = new Map(), anc = null }) {
  const S = spec;
  const font = S.font.family in FONTS ? S.font.family : "Helvetica";
  const baseSize = S.font.size;
  const css = FONTS[font].css;
  const mkId = idFactory();
  const join = joinTipData(tree, table);
  const ancRows = resolveAnc(tree, anc); // imported ancestral states: node id -> row
  const UNROOTED_OK = new Set(["tipLabels", "nodeLabels", "supportSymbols", "tipPoints", "nodePoints", "pies", "scaleBar", "highlight", "silhouette", "textBox", "ancValues"]);
  const isUnrooted = S.layout.type === "unrooted" || S.layout.type === "daylight";
  // unrooted layouts have no tip axis, so tracks, boxes, clade bars and time axes don't apply
  const layers = S.layers.filter((l) => l.visible && (!isUnrooted || (UNROOTED_OK.has(l.type) && (l.type !== "highlight" || l.style === "branches"))));
  const L = (type) => layers.filter((l) => l.type === type);
  const lay = S.layout;
  const type = lay.type;
  const polar = type === "circular" || type === "fan";
  const unrooted = type === "unrooted" || type === "daylight";
  const dir = polar || unrooted ? "right" : lay.direction || "right";
  const vertical = dir === "down" || dir === "up";

  const tf = (size, { italic = false, bold = false, color = "#000000", anchor = "start" } = {}) => ({
    "font-family": css, "font-size": r2(size), ...(italic ? { "font-style": "italic" } : {}),
    ...(bold ? { "font-weight": "bold" } : {}), fill: hex(color), "text-anchor": anchor,
  });

  // ------------------------------------------------ scales (shared per column)
  const scaleCache = new Map();
  const legendReq = new Map(); // key -> legend descriptor
  function scaleFor(column, { forceType } = {}) {
    const key = column + "|" + (forceType || "");
    if (scaleCache.has(key)) return scaleCache.get(key);
    const info = columnInfo(table, column);
    if (!info) return null;
    const vals = [...join.map.values()].map((r) => r[column]);
    const typ = forceType || info.type;
    const sc = makeColorScale(vals, typ, scaleCfg(S, column));
    sc.title = column;
    scaleCache.set(key, sc);
    return sc;
  }
  function wantLegend(key, desc) { if (!legendReq.has(key)) legendReq.set(key, desc); }

  // ------------------------------------------------ ancestral states
  // pies: estimated here (Mk, equal rates) or imported (probability columns, or one column of states)
  function pieData(l) {
    if (l.source !== "imported") return l.column ? asrFor(l.column) : null;
    if (!ancRows.size) return null;
    const cols = l.ancColumn ? null : (anc.probColumns || []);
    if (cols && cols.length >= 2) {
      const probs = new Map();
      ancRows.forEach((r, id) => { const v = Float64Array.from(cols.map((c) => Number(r[c]) || 0)); const sum = v.reduce((a, b) => a + b, 0); if (sum > 0) probs.set(id, v.map((x) => x / sum)); });
      return { type: "discrete", states: cols, probs };
    }
    const col = l.ancColumn || anc.columns.find((c) => c.type === "discrete")?.name;
    if (!col) return null;
    const states = [...new Set([...ancRows.values()].map((r) => r[col]).filter((v) => v != null).map(String))].sort();
    const probs = new Map();
    ancRows.forEach((r, id) => { if (r[col] == null) return; probs.set(id, Float64Array.from(states.map((st) => (st === String(r[col]) ? 1 : 0)))); });
    return { type: "discrete", states, probs };
  }
  function pieScale(l) {
    if (l.source !== "imported") return l.column ? scaleFor(l.column) : null;
    const d = pieData(l); if (!d) return null;
    if (l.column) { const sc = scaleFor(l.column); if (sc && sc.type === "discrete" && d.states.every((st) => st in sc.map)) return sc; }
    return makeColorScale(d.states, "discrete", scaleCfg(S, l.column || "anc:pies"));
  }
  // values at nodes: Brownian motion estimates with 95% intervals, or imported values (with optional bounds)
  function ancValueData(l) {
    if (l.source === "imported") {
      if (!l.ancColumn || !ancRows.size) return null;
      const values = new Map(), ci = new Map();
      ancRows.forEach((r, id) => {
        const v = Number(r[l.ancColumn]); if (r[l.ancColumn] == null || isNaN(v)) return;
        values.set(id, v);
        if (l.lowerColumn && l.upperColumn && r[l.lowerColumn] != null && r[l.upperColumn] != null) ci.set(id, [Number(r[l.lowerColumn]), Number(r[l.upperColumn])]);
      });
      return { values, ci, log: false };
    }
    if (!l.column) return null;
    const res = asrFor(l.column);
    if (!res || res.type !== "continuous") return null;
    return { values: res.values, ci: res.ci || new Map(), log: !!S.scales[l.column]?.log };
  }
  function ancValueScale(l) {
    if (l.column) { const sc = scaleFor(l.column); if (sc && sc.type === "continuous") return sc; }
    const d = ancValueData(l); if (!d) return null;
    return makeColorScale([...d.values.values()], "continuous", scaleCfg(S, "anc:" + (l.ancColumn || "")));
  }
  function asrFor(column) {
    const info = columnInfo(table, column);
    if (!info) return null;
    const ck = column + "|" + lay.branchLengths + "|" + (S.scales[column]?.log ? "log" : "") + "|" + treeKey(tree);
    if (asrCache.has(ck)) return asrCache.get(ck);
    const vals = new Map();
    const logT = info.type === "continuous" && S.scales[column]?.log;
    join.map.forEach((r, name) => vals.set(name, logT ? (r[column] > 0 ? Math.log10(r[column]) : null) : r[column]));
    const useLengths = lay.branchLengths === "lengths";
    let res = null;
    try {
      if (info.type === "continuous") res = continuousASR(tree, vals, { useLengths });
      else {
        const sc = scaleFor(column);
        res = discreteASR(tree, vals, { useLengths, levels: sc?.levels });
      }
    } catch { res = null; }
    asrCache.set(ck, res);
    return res;
  }

  // ------------------------------------------------ layout
  const collapsed = new Set(isUnrooted ? [] : Object.keys(S.collapsed || {}).map(Number));
  const scaled = new Map(Object.entries(S.scaled || {}).map(([k, v]) => [Number(k), v]));
  // collapsed clades: fixed height, or height proportional to the number of species in the clade
  const collapseInfo = new Map(); // id -> { n, slots }
  collapsed.forEach((id) => {
    const node = findById(tree, id); if (!node) return;
    const nTips = descendantTips(node).length;
    const sp = Number(S.collapsed[id]?.species);
    const n = sp > 0 ? sp : nTips;
    const slots = lay.collapseSize === "species" ? Math.max(1, n * (lay.collapsePerSpecies ?? 1)) : (lay.collapseSlots || 2);
    collapseInfo.set(id, { n, nTips, slots });
  });
  const geo = computeLayout(tree, { branchLengths: lay.branchLengths, collapsed, collapseSlots: lay.collapseSlots || 2, collapseWidths: new Map([...collapseInfo].map(([k, v]) => [k, v.slots])), scale: scaled, rootEdge: 0 });
  let rootEdgeUnits = lay.rootEdge && tree.length ? (lay.branchLengths === "lengths" ? tree.length : 0.5) : 0;
  // leave room before the root for node-age bars older than the root (BEAST HPDs)
  const hpdKey = (() => {
    const l = L("hpd")[0]; if (!l) return null;
    if (l.key !== "auto") return l.key;
    const keys = new Set(); walk(tree, (n) => n.annotations && Object.keys(n.annotations).forEach((k) => keys.add(k)));
    return [...keys].find((k) => /height.*95.*HPD/i.test(k)) || [...keys].find((k) => /95.*HPD/i.test(k)) || null;
  })();
  let preRoot = 0;
  if (hpdKey && geo.useLengths) {
    let mx = 0; walk(tree, (n) => { const v = n.annotations?.[hpdKey]; if (Array.isArray(v)) mx = Math.max(mx, Number(v[1]) || 0); });
    preRoot = Math.max(0, mx - geo.maxDepth);
  }
  const drawRootEdge = rootEdgeUnits;
  rootEdgeUnits += preRoot;
  if (rootEdgeUnits) geo.nodes.forEach((v) => { v.depth += rootEdgeUnits; if (v.collapsed) { v.cladeMaxDepth += rootEdgeUnits; v.cladeMinDepth += rootEdgeUnits; } });
  const maxDepth = (geo.maxDepth + rootEdgeUnits) || 1;
  const nSlots = geo.nSlots || 1;

  // tip label text and widths
  const tipLayer = L("tipLabels")[0] || null;
  const tipFont = tipLayer?.fontSize || baseSize;
  const tipText = new Map();
  geo.tips.forEach((t) => {
    let s;
    if (t.collapsed) s = S.collapsed[t.node.id]?.label || t.node.name || `${collapseInfo.get(t.node.id)?.n ?? descendantTips(t.node).length} spp.`;
    else if (tipLayer?.labelColumn && join.map.get(t.node.name)?.[tipLayer.labelColumn] != null) {
      const v = join.map.get(t.node.name)[tipLayer.labelColumn];
      const lab = columnInfo(table, tipLayer.labelColumn)?.type === "discrete" ? S.scales[tipLayer.labelColumn]?.labels?.[String(v)] : null;
      s = (lab && lab.trim()) || String(v);
    }
    else s = t.node.name || "";
    if (tipLayer?.underscores) s = s.replace(/_/g, " ");
    tipText.set(t.node.id, s);
  });
  const tipW = new Map();
  geo.tips.forEach((t) => tipW.set(t.node.id, tipLayer ? textWidth(tipText.get(t.node.id), tipFont, font, tipLayer.italic && !t.collapsed, tipLayer.bold) : 0));
  const maxTipW = Math.max(0, ...tipW.values());
  const labelOffset = tipLayer ? tipLayer.offset : 0;

  // tracks
  const trackLayers = layers.filter((l) => ["heatmap", "bars", "dots"].includes(l.type));
  const trackSpecs = trackLayers.map((l) => {
    if (l.type === "heatmap") {
      const cols = l.columns.filter((c) => columnInfo(table, c));
      return { layer: l, width: cols.length * l.cellWidth + Math.max(0, cols.length - 1) * l.gap, offset: l.offset, cols };
    }
    return { layer: l, width: columnInfo(table, l.column) ? l.width : 0, offset: l.offset };
  }).filter((t) => t.width > 0);
  const tracksW = trackSpecs.reduce((s, t) => s + t.offset + t.width, 0);

  // clade labels (auto levels)
  const cladeLayers = L("cladeLabel").map((l) => {
    let span = null;
    if (l.tips && l.tips.length >= 1) {
      const ps = l.tips.map((nm) => geo.tips.find((t) => t.node.name === nm)).filter(Boolean);
      if (ps.length) span = [Math.min(...ps.map((p) => p.span[0])), Math.max(...ps.map((p) => p.span[1]))];
    } else if (l.nodeId != null && geo.nodes.has(l.nodeId)) span = geo.nodes.get(l.nodeId).span;
    return span ? { layer: l, span, size: l.fontSize || baseSize } : null;
  }).filter(Boolean);
  cladeLayers.sort((a, b) => (a.span[1] - a.span[0]) - (b.span[1] - b.span[0]));
  const levels = [];
  cladeLayers.forEach((c) => {
    if (c.layer.level !== "auto" && Number.isFinite(Number(c.layer.level))) { c.level = Number(c.layer.level); }
    else {
      let lv = 0;
      while ((levels[lv] || []).some((o) => !(c.span[1] <= o[0] + 1e-9 || c.span[0] >= o[1] - 1e-9))) lv++;
      c.level = lv;
    }
    (levels[c.level] = levels[c.level] || []).push(c.span);
  });
  const nLevels = cladeLayers.length ? Math.max(...cladeLayers.map((c) => c.level)) + 1 : 0;
  const levelW = [];
  for (let k = 0; k < nLevels; k++) {
    const cs = cladeLayers.filter((c) => c.level === k);
    levelW[k] = Math.max(...cs.map((c) => c.layer.offset + c.layer.barWidth + c.layer.textOffset +
      (c.layer.rotate ? c.size * 1.2 : textWidth(c.layer.text, c.size, font, c.layer.italic, c.layer.bold))));
  }
  const cladeW0 = levelW.reduce((s, w) => s + w, 0);
  // silhouettes attached beside labels or in an aligned column need room on the outside
  const silAspect = (l) => (l.image ? l.image.viewBox[2] / l.image.viewBox[3] : 1);
  const silW = Math.max(0, ...L("silhouette").filter((l) => l.image && l.anchor !== "free" && l.place !== "node")
    .map((l) => 4 + (vertical ? l.height : l.height * silAspect(l)) + Math.max(0, l.offsetX || 0)));
  const cladeW = cladeW0 + silW;

  // legends (computed before geometry so we can reserve space)
  const legendFont = S.legend.fontSize || baseSize;
  prescanScales();

  function prescanScales() {
    // tip labels / points colouring
    if (tipLayer?.colorBy) { const sc = scaleFor(tipLayer.colorBy); if (sc) wantLegend("col:" + tipLayer.colorBy, { scale: sc, shape: "square" }); }
    L("tipPoints").concat(L("nodePoints")).forEach((l) => { if (l.colorBy) { const sc = scaleFor(l.colorBy); if (sc) wantLegend("col:" + l.colorBy, { scale: sc, shape: l.shape }); } });
    trackSpecs.forEach((t) => {
      if (t.layer.type === "heatmap") t.cols.forEach((c) => { const sc = scaleFor(c); if (sc) wantLegend("col:" + c, { scale: sc, shape: "square" }); });
      else if (t.layer.colorBy) { const sc = scaleFor(t.layer.colorBy); if (sc) wantLegend("col:" + t.layer.colorBy, { scale: sc, shape: "square" }); }
    });
    L("pies").forEach((l) => { const sc = pieScale(l); if (sc && sc.type === "discrete") wantLegend(l.column ? "col:" + l.column : "anc:pies", { scale: sc, shape: "circle" }); });
    L("ancValues").forEach((l) => { const sc = ancValueScale(l); if (sc) wantLegend(l.column ? "col:" + l.column : "anc:" + l.ancColumn, { scale: sc, shape: "circle" }); });
    if (S.branches.colorMode === "asr" && S.branches.colorColumn) { const sc = scaleFor(S.branches.colorColumn); if (sc) wantLegend("col:" + S.branches.colorColumn, { scale: sc, shape: "line" }); }
    if (S.branches.colorMode === "annotation" && S.branches.colorAnnotation) {
      const vals = []; walk(tree, (n) => vals.push(n.annotations?.[S.branches.colorAnnotation]));
      const nums = vals.filter((v) => v != null);
      const typ = nums.length && nums.every((v) => typeof v === "number") ? "continuous" : "discrete";
      const sc = makeColorScale(vals.filter((v) => !Array.isArray(v)), typ, scaleCfg(S, "@" + S.branches.colorAnnotation));
      sc.title = S.branches.colorAnnotation;
      scaleCache.set("@ann", sc);
      wantLegend("ann", { scale: sc, shape: "line" });
    }
    L("supportSymbols").forEach((l) => { if (l.legend) wantLegend("support:" + l.id, { custom: "support", layer: l }); });
    L("highlight").forEach((l) => { if (l.legend && l.label) wantLegend("hl:" + l.id, { custom: "highlight", layer: l }); });
  }

  const legendBlocks = [...legendReq.values()].map((d) => buildLegend(d));
  const showLegend = S.legend.show && legendBlocks.length > 0;
  const legendPos = S.legend.position;
  const legendGap = 10;
  const legendColW = showLegend ? Math.max(...legendBlocks.map((b) => b.w)) : 0;

  // ------------------------------------------------ page geometry
  const W = S.page.widthMM * PT_PER_MM;
  const m = S.page.margin;
  const axisLayer = L("timeAxis")[0] || null;
  const scaleBarLayer = L("scaleBar")[0] || null;
  const geoLayer = L("geoScale")[0] || null;
  const heatColnameH = cartesianColnameExtent();

  function cartesianColnameExtent() {
    let h = 0;
    if (vertical || polar || unrooted) return 0;
    trackSpecs.forEach((t) => {
      if (t.layer.type === "heatmap" && t.layer.colnames) {
        const w = Math.max(0, ...t.cols.map((c) => textWidth(c, baseSize, font)));
        const a = (t.layer.colnameAngle || 0) * DEG;
        h = Math.max(h, Math.abs(Math.sin(a)) * w + Math.abs(Math.cos(a)) * baseSize + 3);
      }
      if ((t.layer.type === "bars" || t.layer.type === "dots") && (t.layer.axis || t.layer.title)) h = Math.max(h, baseSize * (t.layer.axis && t.layer.title ? 2.6 : 1.5) + 4);
    });
    return h;
  }

  let contentW = W - 2 * m - (showLegend && legendPos === "right" ? legendColW + legendGap : 0);
  const axisH = !polar && !unrooted && axisLayer ? baseSize * (axisLayer.label ? 3.2 : 2) + 4 : 0;
  const geoH = !polar && !unrooted && geoLayer ? (geoLayer.levels.length * geoLayer.height) + 2 : 0;
  const sbH = !polar && scaleBarLayer && !axisLayer ? baseSize * 2.2 + 4 : 0;
  const tipSlotPt = lay.tipSpacing || Math.max(tipFont * 1.25, 2);

  let H, cs; // coordinate system
  const outer = (tipLayer ? labelOffset + maxTipW : 0) + tracksW + cladeW + 2;

  if (polar) {
    const span = (type === "circular" ? 360 : 360 - (lay.openAngle || 0)) * DEG;
    const gapFrac = type === "circular" ? 0 : 0;
    const start = (lay.rotation || 0) * DEG + (type === "fan" ? (lay.openAngle || 0) * DEG / 2 : 0);
    // bounding box of a unit sector (with centre)
    const pts = [[0, 0]];
    for (let k = 0; k <= 180; k++) { const th = start + span * k / 180; pts.push([Math.cos(th), -Math.sin(th)]); }
    const bx = d3.extent(pts, (p) => p[0]), by = d3.extent(pts, (p) => p[1]);
    const bw = bx[1] - bx[0], bh = by[1] - by[0];
    let contentH;
    if (S.page.heightMM) contentH = S.page.heightMM * PT_PER_MM - 2 * m - (showLegend && legendPos === "bottom" ? 0 : 0);
    let Rt = contentW / bw;
    if (contentH) Rt = Math.min(Rt, contentH / bh);
    const Rinner = Rt - outer;
    const r0 = Rinner * (lay.innerRadius || 0);
    const uTree = Math.max(10, Rinner - r0);
    const usedH = Rt * bh;
    const cx = m + (-bx[0]) * Rt + (contentW - bw * Rt) / 2;
    const cy = m + (-by[0]) * Rt;
    cs = { kind: "polar", cx, cy, r0, kx: uTree / maxDepth, start, span, gapFrac, uTree };
    H = contentH ? contentH + 2 * m : usedH + 2 * m;
    cs.contentBottom = m + usedH;
  } else if (unrooted) {
    // daylight is O(n^2) per pass, so large trees get fewer passes to keep editing responsive
    const passes = type === "daylight" ? Math.min(lay.daylight || 3, geo.tips.length > 1500 ? 0 : geo.tips.length > 600 ? 1 : 10) : 0;
    const ul = unrootedLayout(tree, { branchLengths: lay.branchLengths, daylight: passes });
    const xs = [...ul.xy.values()];
    const ex = d3.extent(xs, (p) => p[0]), ey = d3.extent(xs, (p) => p[1]);
    const pad = (tipLayer ? labelOffset + maxTipW : 0) + 4;
    const bw = (ex[1] - ex[0]) || 1, bh = (ey[1] - ey[0]) || 1;
    let s = (contentW - 2 * pad) / bw;
    if (S.page.heightMM) s = Math.min(s, (S.page.heightMM * PT_PER_MM - 2 * m - 2 * pad) / bh);
    const usedH = bh * s + 2 * pad;
    H = S.page.heightMM ? S.page.heightMM * PT_PER_MM : usedH + 2 * m + sbH;
    const ox = m + pad - ex[0] * s + (contentW - 2 * pad - bw * s) / 2;
    const oy = m + pad - ey[0] * s;
    cs = { kind: "free", xy: ul.xy, parentOf: ul.parentOf, s, ox, oy, contentBottom: m + usedH };
  } else {
    // cartesian: u = depth axis, v = tip axis (slots)
    const bottomExtra = Math.max(heatColnameH, axisH + geoH) + sbH;
    if (!vertical) {
      const availU = contentW - tracksW - cladeW;
      // solve kx so that every tip label fits
      let kx = Infinity;
      if (tipLayer && tipLayer.align) kx = (availU - labelOffset - maxTipW) / maxDepth;
      else geo.tips.forEach((t) => {
        const d = t.collapsed ? t.cladeMaxDepth : t.depth;
        const need = tipLayer ? labelOffset + tipW.get(t.node.id) : 0;
        if (d > 0) kx = Math.min(kx, (availU - need) / d);
      });
      if (!isFinite(kx) || kx <= 0) kx = Math.max(1, availU * 0.3 / maxDepth);
      let ky;
      if (S.page.heightMM) ky = (S.page.heightMM * PT_PER_MM - 2 * m - bottomExtra - (showLegend && legendPos === "bottom" ? legendRowH() : 0)) / nSlots;
      else ky = tipSlotPt;
      const treeH = ky * nSlots;
      H = S.page.heightMM ? S.page.heightMM * PT_PER_MM : treeH + bottomExtra + 2 * m + (showLegend && legendPos === "bottom" ? legendRowH() + legendGap : 0);
      if (showLegend && legendPos === "right") H = Math.max(H, legendStackH() + 2 * m);
      cs = { kind: "cart", dir, kx, ky, x0: m, y0: m, uSpan: contentW, treeH, contentBottom: m + treeH };
    } else {
      const treeW = contentW;
      const ky = treeW / nSlots;
      const availU = S.page.heightMM ? S.page.heightMM * PT_PER_MM - 2 * m - bottomExtra - (showLegend && legendPos === "bottom" ? legendRowH() + legendGap : 0) : Math.max(120, treeW * 0.55);
      const uTree = availU - (tipLayer ? labelOffset + maxTipW : 0) - tracksW - cladeW;
      const kx = Math.max(1, uTree) / maxDepth;
      const uSpan = availU;
      H = (S.page.heightMM ? S.page.heightMM * PT_PER_MM : uSpan + bottomExtra + 2 * m + (showLegend && legendPos === "bottom" ? legendRowH() + legendGap : 0));
      cs = { kind: "cart", dir, kx, ky, x0: m, y0: m, uSpan, treeH: treeW, contentBottom: m + uSpan };
    }
  }

  function legendStackH() { return legendBlocks.reduce((s, b) => s + b.h + 8, 0); }
  function legendRowH() { return Math.max(0, ...legendBlocks.map((b) => b.h)); }

  // ------------------------------------------------ coordinate functions
  // u: pt along the depth axis from the root; p: tip-axis position in slots
  function P(u, p) {
    if (cs.kind === "polar") {
      const th = angleOf(p); const r = cs.r0 + u;
      return [cs.cx + r * Math.cos(th), cs.cy - r * Math.sin(th)];
    }
    const v = p * cs.ky;
    switch (cs.dir) {
      case "left": return [cs.x0 + cs.uSpan - u, cs.y0 + v];
      case "down": return [cs.x0 + v, cs.y0 + u];
      case "up": return [cs.x0 + v, cs.y0 + cs.uSpan - u];
      default: return [cs.x0 + u, cs.y0 + v];
    }
  }
  const angleOf = (p) => cs.start + (p / nSlots) * cs.span;
  const U = (depth) => depth * cs.kx;
  const pt = (xy) => `${r2(xy[0])},${r2(xy[1])}`;
  const freeXY = (id) => { const [x, y] = cs.xy.get(id); return [cs.ox + x * cs.s, cs.oy + y * cs.s]; };
  function nodeXY(id) {
    if (cs.kind === "free") return freeXY(id);
    const n = geo.nodes.get(id);
    return P(U(n.depth), n.pos);
  }

  // Path for an arc / line at constant u between positions pa, pb (along the tip axis)
  function arcTo(u, pa, pb) {
    if (cs.kind !== "polar") return "L" + pt(P(u, pb));
    const r = cs.r0 + u;
    const a0 = angleOf(pa), a1 = angleOf(pb);
    if (r < 1e-6) return "L" + pt(P(u, pb));
    const large = Math.abs(a1 - a0) > Math.PI ? 1 : 0;
    const sweep = a1 > a0 ? 0 : 1;
    return `A${r2(r)},${r2(r)} 0 ${large} ${sweep} ${pt(P(u, pb))}`;
  }
  // Closed band between depths u1..u2 and positions pa..pb
  function bandPath(u1, u2, pa, pb, radius = 0) {
    if (cs.kind === "polar") {
      return "M" + pt(P(u1, pa)) + arcTo(u1, pa, pb) + "L" + pt(P(u2, pb)) + arcTo(u2, pb, pa) + "Z";
    }
    const [xa, ya] = P(u1, pa), [xb, yb] = P(u2, pb);
    const x = Math.min(xa, xb), y = Math.min(ya, yb), w = Math.abs(xb - xa), h = Math.abs(yb - ya);
    if (radius > 0) {
      const rr = Math.min(radius, w / 2, h / 2);
      return `M${r2(x + rr)},${r2(y)}H${r2(x + w - rr)}Q${r2(x + w)},${r2(y)} ${r2(x + w)},${r2(y + rr)}V${r2(y + h - rr)}Q${r2(x + w)},${r2(y + h)} ${r2(x + w - rr)},${r2(y + h)}H${r2(x + rr)}Q${r2(x)},${r2(y + h)} ${r2(x)},${r2(y + h - rr)}V${r2(y + rr)}Q${r2(x)},${r2(y)} ${r2(x + rr)},${r2(y)}Z`;
    }
    return `M${r2(x)},${r2(y)}H${r2(x + w)}V${r2(y + h)}H${r2(x)}Z`;
  }
  // Text placed beyond (u,p) reading outward along the depth axis
  function textOut(u, p, str, style, extra = {}) {
    const size = Number(style["font-size"]);
    if (cs.kind === "polar") {
      const th = angleOf(p); const [x, y] = P(u, p);
      let rot = -th / DEG; let anchor = "start";
      const c = Math.cos(th);
      if (c < -1e-9) { rot += 180; anchor = "end"; }
      return el("text", { x: r2(x), y: r2(y + size * 0.35), ...style, "text-anchor": anchor, transform: `rotate(${r2(rot)} ${r2(x)} ${r2(y)})`, ...extra }, null, str);
    }
    const [x, y] = P(u, p);
    switch (cs.dir) {
      case "left": return el("text", { x: r2(x), y: r2(y + size * 0.35), ...style, "text-anchor": "end", ...extra }, null, str);
      case "down": return el("text", { x: r2(x), y: r2(y), ...style, "text-anchor": "start", transform: `rotate(90 ${r2(x)} ${r2(y)})`, dy: undefined, ...extra, ...shift(x, y, size, 90) }, null, str);
      case "up": return el("text", { x: r2(x), y: r2(y), ...style, "text-anchor": "start", transform: `rotate(-90 ${r2(x)} ${r2(y)})`, ...extra, ...shift(x, y, size, -90) }, null, str);
      default: return el("text", { x: r2(x), y: r2(y + size * 0.35), ...style, "text-anchor": "start", ...extra }, null, str);
    }
  }
  // For rotated text we shift the baseline perpendicular to the reading direction so the text is centred on the point
  function shift(x, y, size, deg) {
    // rotate(deg) about (x,y): baseline offset +0.35*size along local y => in page coords
    const a = deg * DEG; const off = size * 0.35;
    return { x: r2(x - Math.sin(a) * off), y: r2(y + Math.cos(a) * off), transform: `rotate(${deg} ${r2(x - Math.sin(a) * off)} ${r2(y + Math.cos(a) * off)})` };
  }
  // Text centred at (u,p) reading along the tip axis
  function textAlong(u, p, str, style, { rotate = false } = {}) {
    const size = Number(style["font-size"]);
    const [x, y] = P(u, p);
    if (cs.kind === "polar") {
      const th = angleOf(p);
      if (rotate) {
        // tangential text
        let rot = -th / DEG + 90;
        if (Math.sin(th) < 0) {
          // lower half: flip so the text is upright, and move the baseline outward by the glyph height
          rot -= 180;
          const [xx, yy] = P(u + size * 0.75, p);
          return el("text", { x: r2(xx), y: r2(yy), ...style, "text-anchor": "middle", transform: `rotate(${r2(rot)} ${r2(xx)} ${r2(yy)})` }, null, str);
        }
        return el("text", { x: r2(x), y: r2(y), ...style, "text-anchor": "middle", transform: `rotate(${r2(rot)} ${r2(x)} ${r2(y)})` }, null, str);
      }
      return textOut(u, p, str, style);
    }
    if (cs.dir === "right" || cs.dir === "left") {
      if (rotate) {
        const deg = cs.dir === "right" ? 90 : -90;
        return el("text", { ...style, "text-anchor": "middle", ...shiftCentered(x, y, deg, size, cs.dir === "right" ? 1 : -1) }, null, str);
      }
      return el("text", { x: r2(x), y: r2(y + size * 0.35), ...style, "text-anchor": cs.dir === "right" ? "start" : "end" }, null, str);
    }
    if (rotate) return textOut(u, p, str, style);
    return el("text", { x: r2(x), y: r2(cs.dir === "down" ? y + size * 0.9 : y - size * 0.2), ...style, "text-anchor": "middle" }, null, str);
  }
  function shiftCentered(x, y, deg, size, sgn) {
    const xx = x + sgn * size * 0.8;
    return { x: r2(xx), y: r2(y), transform: `rotate(${deg} ${r2(xx)} ${r2(y)})` };
  }

  // ------------------------------------------------ branch styling
  const br = S.branches;
  const edgeColor = new Map(); // node id -> colour (edge leading to node)
  const edgeGradient = new Map(); // node id -> [c0, c1] (continuous ASR)
  let branchASR = null;
  if (br.colorMode === "asr" && br.colorColumn) {
    branchASR = asrFor(br.colorColumn);
    const sc = scaleFor(br.colorColumn);
    if (branchASR && sc) {
      if (branchASR.type === "continuous") {
        // scale on reconstructed range
        const isLog = !!S.scales[br.colorColumn]?.log;
        const back = (v) => (isLog ? Math.pow(10, v) : v);
        const csc = makeColorScale([back(branchASR.min), back(branchASR.max), ...[...join.map.values()].map((r) => r[br.colorColumn])], "continuous", scaleCfg(S, br.colorColumn));
        csc.title = br.colorColumn;
        legendReq.set("col:" + br.colorColumn, { scale: csc, shape: "line" });
        walk(tree, (n, p) => { if (p) edgeGradient.set(n.id, [back(branchASR.values.get(p.id)), back(branchASR.values.get(n.id))]); });
        branchASR.scale = csc;
      } else {
        walk(tree, (n, p) => {
          const probs = branchASR.probs.get(n.id); if (!probs) return;
          let best = 0; probs.forEach((v, i) => { if (v > probs[best]) best = i; });
          edgeColor.set(n.id, sc.fn(branchASR.states[best]));
          if (br.discreteStyle === "split" && p) {
            const pp = branchASR.probs.get(p.id); let pb = 0; pp.forEach((v, i) => { if (v > pp[pb]) pb = i; });
            edgeGradient.set(n.id, ["D", sc.fn(branchASR.states[pb]), sc.fn(branchASR.states[best])]);
          }
        });
      }
    }
  } else if (br.colorMode === "annotation" && br.colorAnnotation) {
    const sc = scaleCache.get("@ann");
    walk(tree, (n) => { const v = n.annotations?.[br.colorAnnotation]; if (v != null && !Array.isArray(v)) edgeColor.set(n.id, sc.fn(v)); });
  }
  // clade highlights in "branches" style colour the clade's edges (applied in list order, smaller clades win)
  L("highlight").filter((h) => h.style === "branches" && geo.nodes.has(h.nodeId))
    .sort((a, b) => spanSize(b) - spanSize(a))
    .forEach((h) => {
      const n = geo.nodes.get(h.nodeId).node;
      walk(n, (d) => { edgeColor.set(d.id, hex(h.fill)); });
    });
  function spanSize(h) { const s = geo.nodes.get(h.nodeId).span; return s[1] - s[0]; }

  const lowSup = br.lowSupport?.enabled ? br.lowSupport : null;
  const supScaleMax = (() => { let mx = 0; walk(tree, (n) => { const s = supportOf(n, lowSup?.key || "auto"); if (s != null) mx = Math.max(mx, s); }); return mx; })();
  const isLow = (n) => {
    if (!lowSup || isTip(n)) return false;
    const s = supportOf(n, lowSup.key || "auto");
    if (s == null) return false;
    const thr = supScaleMax > 1.0001 && lowSup.threshold <= 1 ? lowSup.threshold * 100 : lowSup.threshold;
    return s < thr;
  };

  // ------------------------------------------------ build groups
  const root = [];
  const nodeMeta = new Map();

  // background bands / grid (time axis + geo)
  const bgGroup = [];
  let timeOf = null; // depth -> time value
  let axisStartDepth = 0;
  if (axisLayer || geoLayer) {
    const age0 = (axisLayer?.rootAge ?? maxDepth - rootEdgeUnits);
    const k = age0 / (maxDepth - rootEdgeUnits || 1);
    timeOf = (depth) => (axisLayer?.mode === "distance" ? (depth - rootEdgeUnits) * k : age0 - (depth - rootEdgeUnits) * k);
    axisStartDepth = preRoot ? rootEdgeUnits - preRoot : rootEdgeUnits;
  }
  function depthAtTime(t) {
    // inverse of timeOf (linear)
    const t0 = timeOf(rootEdgeUnits), t1 = timeOf(maxDepth);
    return rootEdgeUnits + (t - t0) / ((t1 - t0) || 1) * (maxDepth - rootEdgeUnits);
  }

  const pFirst = 0, pLast = nSlots;
  if (timeOf && cs.kind !== "free") {
    const t0 = timeOf(axisStartDepth), t1 = timeOf(maxDepth);
    const ticks = d3.scaleLinear().domain([Math.min(t0, t1), Math.max(t0, t1)]).nice(axisLayer?.ticks || 5).ticks(axisLayer?.ticks || 5)
      .filter((t) => t >= Math.min(t0, t1) - 1e-9 && t <= Math.max(t0, t1) + 1e-9);
    if (axisLayer && axisLayer.grid !== "none") {
      const g = [];
      if (axisLayer.grid === "bands") {
        const sorted = [...ticks].sort((a, b) => depthAtTime(a) - depthAtTime(b));
        for (let i = 0; i < sorted.length - 1; i += 2) {
          g.push(el("path", { d: bandPath(U(depthAtTime(sorted[i])), U(depthAtTime(sorted[i + 1])), pFirst, pLast), fill: hex(axisLayer.gridColor), stroke: "none", "fill-opacity": 0.5 }));
        }
      } else {
        ticks.forEach((t) => {
          const u = U(depthAtTime(t));
          g.push(el("path", { d: "M" + pt(P(u, pFirst)) + arcTo(u, pFirst, pLast), fill: "none", stroke: hex(axisLayer.gridColor), "stroke-width": 0.4, ...(axisLayer.grid === "dashed" ? { "stroke-dasharray": "2 2" } : {}) }));
        });
      }
      bgGroup.push(el("g", { id: mkId("time-grid") }, g));
    }
    if (geoLayer && geoLayer.bands && axisLayer?.mode !== "distance") {
      const lvl = geoLayer.levels[geoLayer.levels.length - 1] || "period";
      const g = [];
      GEO[lvl].forEach(([name, , a0, a1, col]) => {
        const lo = Math.max(Math.min(a0, a1), Math.min(t0, t1)), hi = Math.min(Math.max(a0, a1), Math.max(t0, t1));
        if (hi <= lo) return;
        g.push(el("path", { d: bandPath(U(depthAtTime(hi)), U(depthAtTime(lo)), pFirst, pLast), fill: hex(col), "fill-opacity": geoLayer.bandOpacity, stroke: "none", "data-name": name }));
      });
      bgGroup.push(el("g", { id: mkId("geo-bands") }, g));
    }
  }
  if (bgGroup.length) root.push(el("g", { id: mkId("background") }, bgGroup));

  // highlights (box styles)
  const hlEls = [];
  L("highlight").filter((h) => h.style !== "branches" && geo.nodes.has(h.nodeId)).forEach((h) => {
    const info = geo.nodes.get(h.nodeId);
    const parentInfo = info.parentId != null ? geo.nodes.get(info.parentId) : null;
    const u1 = parentInfo ? U((info.depth + parentInfo.depth) / 2) : Math.max(0, U(info.depth) - 4);
    let u2 = U(maxDepthOf(info));
    if (h.extend === "labels" && tipLayer) u2 = Math.max(...cladeTips(info).map((t) => labelEndU(t)));
    if (h.extend === "tracks") u2 = trackEndU();
    const d = bandPath(u1, u2 + 1, info.span[0], info.span[1], h.style === "round" ? 4 : 0);
    if (h.style === "gradient") {
      const gid = mkId("grad-" + (h.label || "clade"));
      const [x1, y1] = P(u1, info.pos), [x2, y2] = P(u2, info.pos);
      hlEls.push(el("g", { id: mkId("highlight-" + (h.label || h.nodeId)) }, [
        el("defs", {}, [el("linearGradient", { id: gid, gradientUnits: "userSpaceOnUse", x1: r2(x1), y1: r2(y1), x2: r2(x2), y2: r2(y2) }, [
          el("stop", { offset: "0", "stop-color": hex(h.fill), "stop-opacity": h.opacity }),
          el("stop", { offset: "1", "stop-color": hex(h.fill), "stop-opacity": 0 }),
        ])]),
        el("path", { d, fill: `url(#${gid})`, stroke: "none" }),
      ]));
    } else {
      hlEls.push(el("path", { id: mkId("highlight-" + (h.label || h.nodeId)), d, fill: hex(h.fill), "fill-opacity": h.opacity, stroke: "none" }));
    }
  });
  if (hlEls.length) root.push(el("g", { id: mkId("clade-highlights") }, hlEls));

  function maxDepthOf(info) {
    if (info.tip) return info.collapsed ? info.cladeMaxDepth : info.depth;
    let mx = info.depth;
    walk(info.node, (n) => { const i = geo.nodes.get(n.id); if (i) mx = Math.max(mx, i.collapsed ? i.cladeMaxDepth : i.depth); });
    return mx;
  }
  function cladeTips(info) { return geo.tips.filter((t) => t.span[0] >= info.span[0] - 1e-9 && t.span[1] <= info.span[1] + 1e-9); }
  function tipDepthU(t) { return U(t.collapsed ? t.cladeMaxDepth : t.depth); }
  function labelStartU(t) { return (tipLayer?.align ? U(maxDepth) : tipDepthU(t)) + labelOffset; }
  function labelEndU(t) { return labelStartU(t) + (tipW.get(t.node.id) || 0); }
  const labelsEndU = tipLayer ? Math.max(...geo.tips.map(labelEndU)) : U(maxDepth);
  let trackCursor = labelsEndU;
  const rinfo = { labelsEndU, tracks: {}, clades: {} }; // positions kept for the R code export
  function trackEndU() { return labelsEndU + tracksW; }

  // HPD bars
  L("hpd").forEach((l) => {
    const key = hpdKey;
    if (!key) return;
    const els = [];
    // heights are measured back from the youngest tip (BEAST convention)
    geo.nodes.forEach((info) => {
      const v = info.node.annotations?.[key];
      if (!Array.isArray(v) || v.length < 2 || info.tip) return;
      const d1 = maxDepth - Number(v[1]), d0 = maxDepth - Number(v[0]);
      const u1 = U(Math.min(d0, d1)), u2 = U(Math.max(d0, d1));
      const half = (l.width / 2) / (cs.kind === "cart" ? cs.ky : 1);
      if (cs.kind === "cart") els.push(el("path", { d: bandPath(u1, u2, info.pos - half, info.pos + half), fill: hex(l.color), "fill-opacity": l.opacity, stroke: "none" }));
      else if (cs.kind === "polar") els.push(el("path", { d: "M" + pt(P(u1, info.pos)) + "L" + pt(P(u2, info.pos)), stroke: hex(l.color), "stroke-opacity": l.opacity, "stroke-width": l.width, fill: "none" }));
    });
    if (els.length) root.push(el("g", { id: mkId("node-age-bars") }, els));
  });

  // ------------------------------------------------ branches
  const branchEls = [];
  const baseStroke = { fill: "none", stroke: hex(br.color), "stroke-width": br.width, "stroke-linecap": br.lineCap, "stroke-linejoin": "round" };
  function edgePath(info, parentInfo) {
    if (cs.kind === "free") return "M" + pt(freeXY(parentInfo.node.id)) + "L" + pt(freeXY(info.node.id));
    const up = U(parentInfo.depth), uc = U(info.depth);
    const pp = parentInfo.pos, pc = info.pos;
    switch (type) {
      case "slanted": return "M" + pt(P(up, pp)) + "L" + pt(P(uc, pc));
      case "roundrect": {
        // corner radius as a fraction of the shorter leg of the elbow, so the control is visible at every scale
        if (Math.abs(pc - pp) < 1e-9) return "M" + pt(P(up, pp)) + "L" + pt(P(uc, pc));
        const f = Math.max(0, Math.min(1, lay.rounding ?? 0.5));
        const rr = f * Math.min(Math.abs(uc - up), Math.abs(pc - pp) * cs.ky);
        if (rr < 0.05) return "M" + pt(P(up, pp)) + "L" + pt(P(up, pc)) + "L" + pt(P(uc, pc));
        const sgn = pc > pp ? 1 : -1;
        const pMid = pc - sgn * rr / cs.ky;
        const k = 0.5523; // circular arc as a cubic
        return "M" + pt(P(up, pp)) + "L" + pt(P(up, pMid)) + "C" + pt(P(up, pMid + sgn * k * rr / cs.ky)) + " " + pt(P(up + (1 - k) * rr, pc)) + " " + pt(P(up + rr, pc)) + "L" + pt(P(uc, pc));
      }
      case "ellipse": {
        // quarter ellipse: leaves the parent along the tip axis and meets the child along the depth axis
        const k = 0.5523;
        return "M" + pt(P(up, pp)) + "C" + pt(P(up, pp + k * (pc - pp))) + " " + pt(P(uc - k * (uc - up), pc)) + " " + pt(P(uc, pc));
      }
      case "curved": {
        // S-shaped curve out of the parent node, then straight on to the child
        const dv = Math.abs(pc - pp) * cs.ky;
        const len = Math.min(Math.abs(uc - up), Math.max(4, dv * (lay.curveLength ?? 1)));
        const um = up + len / 2, ue = up + len;
        return "M" + pt(P(up, pp)) + "C" + pt(P(um, pp)) + " " + pt(P(um, pc)) + " " + pt(P(ue, pc)) + (ue < uc - 1e-6 ? "L" + pt(P(uc, pc)) : "");
      }
      default: // rectangular / circular / fan
        return "M" + pt(P(up, pp)) + arcTo(up, pp, pc) + "L" + pt(P(uc, pc));
    }
  }
  // Points (u, p) along an edge, following the same shape as edgePath for the current layout.
  function edgePointsUP(up, pp, uc, pc) {
    const pts = [[up, pp]];
    const line = (u1, p1, n = 1) => { const [u0, p0] = pts[pts.length - 1]; for (let k = 1; k <= n; k++) pts.push([u0 + (u1 - u0) * k / n, p0 + (p1 - p0) * k / n]); };
    const cubic = (a, b, c, n = 16) => {
      const [u0, p0] = pts[pts.length - 1];
      for (let k = 1; k <= n; k++) {
        const t = k / n, m = 1 - t;
        pts.push([m * m * m * u0 + 3 * m * m * t * a[0] + 3 * m * t * t * b[0] + t * t * t * c[0], m * m * m * p0 + 3 * m * m * t * a[1] + 3 * m * t * t * b[1] + t * t * t * c[1]]);
      }
    };
    const kk = 0.5523;
    switch (type) {
      case "slanted": line(uc, pc); break;
      case "roundrect": {
        const f = Math.max(0, Math.min(1, lay.rounding ?? 0.5));
        const rr = f * Math.min(Math.abs(uc - up), Math.abs(pc - pp) * cs.ky);
        if (rr < 0.05 || Math.abs(pc - pp) < 1e-9) { line(up, pc); line(uc, pc); break; }
        const sgn = pc > pp ? 1 : -1; const pMid = pc - sgn * rr / cs.ky;
        line(up, pMid); cubic([up, pMid + sgn * kk * rr / cs.ky], [up + (1 - kk) * rr, pc], [up + rr, pc]); line(uc, pc);
        break;
      }
      case "ellipse": cubic([up, pp + kk * (pc - pp)], [uc - kk * (uc - up), pc], [uc, pc], 24); break;
      case "curved": {
        const dv = Math.abs(pc - pp) * cs.ky;
        const len = Math.min(Math.abs(uc - up), Math.max(4, dv * (lay.curveLength ?? 1)));
        cubic([up + len / 2, pp], [up + len / 2, pc], [up + len, pc]);
        if (up + len < uc - 1e-6) line(uc, pc);
        break;
      }
      default: line(up, pc, cs.kind === "polar" ? Math.max(1, Math.ceil(Math.abs(pc - pp) / nSlots * 360 / 3)) : 1); line(uc, pc);
    }
    return pts;
  }

  function segmentedEdge(info, parentInfo, c0, c1, scaleFn, discrete) {
    // colour an edge along its length (contMap style), following the layout's branch shape
    const isLogScale = !discrete && branchASR?.scale?.log && c0 > 0 && c1 > 0;
    const colorAt = (t) => discrete ? (t < 0.5 ? c0 : c1) : scaleFn(isLogScale ? c0 * Math.pow(c1 / c0, t) : c0 + (c1 - c0) * t);
    let pts; // screen points with their position t (0 at parent, 1 at child) along the depth axis
    if (cs.kind === "free") {
      const a = freeXY(parentInfo.node.id), b = freeXY(info.node.id);
      pts = [[...a, 0], [...b, 1]];
    } else {
      const up = U(parentInfo.depth), uc = U(info.depth);
      const span = (uc - up) || 1;
      pts = edgePointsUP(up, parentInfo.pos, uc, info.pos).map(([u, p]) => [...P(u, p), Math.max(0, Math.min(1, (u - up) / span))]);
    }
    // merge into runs of similar colour, splitting long straight pieces so the gradient is smooth
    const out = []; let run = [pts[0]]; let runColor = null;
    const flush = () => { if (run.length > 1) out.push(el("path", { d: "M" + run.map((q) => `${r2(q[0])},${r2(q[1])}`).join("L"), ...baseStroke, stroke: runColor })); };
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0, t0] = pts[i - 1], [x1, y1, t1] = pts[i];
      const n = discrete ? (t0 < 0.5 && t1 > 0.5 ? 2 : 1) : Math.max(1, Math.min(40, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 2.5)));
      for (let k = 1; k <= n; k++) {
        const fa = (k - 1) / n, fb = k / n;
        const q = [x0 + (x1 - x0) * fb, y0 + (y1 - y0) * fb, t0 + (t1 - t0) * fb];
        const c = colorAt(t0 + (t1 - t0) * (fa + fb) / 2);
        if (runColor === null) runColor = c;
        if (c !== runColor) { const last = run[run.length - 1]; flush(); run = [last]; runColor = c; }
        run.push(q);
      }
    }
    flush();
    return out;
  }

  geo.nodes.forEach((info) => {
    const n = info.node;
    nodeMeta.set(n.id, { xy: nodeXY(n.id), tip: info.tip, collapsed: info.collapsed, name: n.name });
    if (info.parentId == null) return;
    // skip nodes hidden inside collapsed clades: computeLayout doesn't create them
    const parentInfo = geo.nodes.get(info.parentId);
    const dash = isLow(n) ? { "stroke-dasharray": lowSup.dash } : {};
    const grad = edgeGradient.get(n.id);
    if (grad && branchASR) {
      const gid = mkId("edge-" + (n.name && isTip(n) ? n.name : "node" + n.id));
      if (grad[0] === "D") branchEls.push(el("g", { id: gid }, segmentedEdge(info, parentInfo, grad[1], grad[2], null, true)));
      else if (isFinite(grad[0]) && isFinite(grad[1])) branchEls.push(el("g", { id: gid }, segmentedEdge(info, parentInfo, grad[0], grad[1], branchASR.scale.fn, false)));
      else branchEls.push(el("path", { d: edgePath(info, parentInfo), ...baseStroke, stroke: hex("#BBBBBB"), ...dash }));
      return;
    }
    const col = edgeColor.get(n.id);
    branchEls.push(el("path", { d: edgePath(info, parentInfo), ...baseStroke, ...(col ? { stroke: col } : {}), ...dash }));
  });
  // root edge
  if (drawRootEdge && cs.kind !== "free") {
    const r = geo.nodes.get(geo.rootId);
    branchEls.unshift(el("path", { d: "M" + pt(P(U(r.depth - drawRootEdge), r.pos)) + "L" + pt(P(U(r.depth), r.pos)), ...baseStroke }));
  }
  root.push(el("g", { id: mkId("tree-branches") }, branchEls));

  // collapsed triangles
  const colEls = [];
  geo.tips.filter((t) => t.collapsed).forEach((t) => {
    const w = t.span[1] - t.span[0];
    const pad = Math.min(0.15 * w, 0.35 * (t.factor || 1));
    const shape = lay.collapseShape || "max";
    const dTop = shape === "min" || shape === "mixed" ? t.cladeMinDepth : t.cladeMaxDepth;
    const dBot = shape === "min" ? t.cladeMinDepth : t.cladeMaxDepth;
    const a = P(U(t.depth), t.pos), b = P(U(Math.max(dTop, t.depth)), t.span[0] + pad), c = P(U(Math.max(dBot, t.depth)), t.span[1] - pad);
    const col = S.collapsed[t.node.id]?.fill || "#BDBDBD";
    colEls.push(el("path", { id: mkId("collapsed-" + (tipText.get(t.node.id) || t.node.id)), d: `M${pt(a)}L${pt(b)}${cs.kind === "polar" && dTop === dBot ? arcTo(U(Math.max(dTop, t.depth)), t.span[0] + pad, t.span[1] - pad) : "L" + pt(c)}Z`, fill: hex(col), stroke: hex(edgeColor.get(t.node.id) || br.color), "stroke-width": br.width, "stroke-linejoin": "round" }));
  });
  if (colEls.length) root.push(el("g", { id: mkId("collapsed-clades") }, colEls));

  // taxa links
  L("taxaLinks").forEach((l) => {
    const els = [];
    (l.links || []).forEach((lk) => {
      const a = geo.tips.find((t) => t.node.name === lk.from), b = geo.tips.find((t) => t.node.name === lk.to);
      if (!a || !b) return;
      const ua = tipDepthU(a), ub = tipDepthU(b);
      let d;
      if (cs.kind === "polar") {
        const pa = P(ua, a.pos), pb = P(ub, b.pos), c = [cs.cx, cs.cy];
        const k = 1 - (l.curvature ?? 0.5);
        const ctrl = [c[0] + (pa[0] + pb[0] - 2 * c[0]) / 2 * k, c[1] + (pa[1] + pb[1] - 2 * c[1]) / 2 * k];
        d = `M${pt(pa)}Q${pt(ctrl)} ${pt(pb)}`;
      } else if (cs.kind === "cart") {
        const umax = Math.max(ua, ub) + Math.abs(a.pos - b.pos) * cs.ky * (l.curvature ?? 0.5);
        d = `M${pt(P(ua, a.pos))}C${pt(P(umax, a.pos))} ${pt(P(umax, b.pos))} ${pt(P(ub, b.pos))}`;
      } else return;
      els.push(el("path", { d, fill: "none", stroke: hex(lk.color || l.color), "stroke-width": l.width, "stroke-opacity": l.opacity, ...(l.dashed ? { "stroke-dasharray": "2 1.5" } : {}) }));
    });
    if (els.length) root.push(el("g", { id: mkId("taxa-links") }, els));
  });

  // points
  const shapeEl = (shape, x, y, size, attrs) => {
    const r = size / 2;
    switch (shape) {
      case "square": return el("rect", { x: r2(x - r), y: r2(y - r), width: r2(size), height: r2(size), ...attrs });
      case "triangle": return el("path", { d: `M${r2(x)},${r2(y - r * 1.15)}L${r2(x + r)},${r2(y + r * 0.85)}L${r2(x - r)},${r2(y + r * 0.85)}Z`, ...attrs });
      case "diamond": return el("path", { d: `M${r2(x)},${r2(y - r * 1.2)}L${r2(x + r)},${r2(y)}L${r2(x)},${r2(y + r * 1.2)}L${r2(x - r)},${r2(y)}Z`, ...attrs });
      default: return el("circle", { cx: r2(x), cy: r2(y), r: r2(r), ...attrs });
    }
  };
  L("nodePoints").forEach((l) => {
    const sc = l.colorBy ? null : null;
    void sc;
    const els = [];
    geo.nodes.forEach((info) => {
      if (info.tip) return;
      if (!l.includeRoot && info.parentId == null) return;
      const [x, y] = nodeXY(info.node.id);
      els.push(shapeEl(l.shape, x, y, l.size, { fill: hex(l.fill), stroke: l.stroke === "none" ? "none" : hex(l.stroke), "stroke-width": l.strokeWidth }));
    });
    root.push(el("g", { id: mkId("node-points") }, els));
  });

  // support symbols
  L("supportSymbols").forEach((l) => {
    const els = [];
    let mx = 0; walk(tree, (n) => { const s = supportOf(n, l.key); if (s != null) mx = Math.max(mx, s); });
    const pct = l.percentScale === "auto" ? mx > 1.0001 : l.percentScale === true;
    const th = [...l.thresholds].sort((a, b) => b.min - a.min);
    geo.nodes.forEach((info) => {
      if (info.tip || info.parentId == null) return;
      const s = supportOf(info.node, l.key);
      if (s == null) return;
      const v = pct ? s / 100 : s;
      const t = th.find((x) => v >= x.min);
      if (!t) return;
      const [x, y] = nodeXY(info.node.id);
      els.push(shapeEl(l.shape, x, y, l.size, { fill: hex(t.fill), stroke: l.stroke === "none" ? "none" : hex(l.stroke), "stroke-width": l.strokeWidth }));
    });
    root.push(el("g", { id: mkId("support-symbols") }, els));
  });

  // node labels
  L("nodeLabels").forEach((l) => {
    const size = l.fontSize || baseSize * 0.85;
    const els = [];
    geo.nodes.forEach((info) => {
      if (info.tip) return;
      const n = info.node;
      let v = null;
      if (l.source === "support") v = supportOf(n, "auto");
      else if (l.source === "name") v = n.name || null;
      else if (l.source === "age") v = timeOf ? timeOf(info.depth) : (maxDepth - info.depth);
      else if (l.source === "annotation") v = n.annotations?.[l.annotationKey] ?? null;
      if (v == null || v === "" || Array.isArray(v)) return;
      if (typeof v === "number") {
        if (l.min != null && v < l.min) return;
        if (l.max != null && v > l.max) return;
        v = l.percent ? Math.round(v * 100) : l.decimals != null ? v.toFixed(l.decimals) : fmt(v);
      }
      const [x, y] = nodeXY(n.id);
      const style = tf(size, { color: l.color, anchor: "end" });
      if (cs.kind === "cart" && (cs.dir === "right" || cs.dir === "left")) {
        const sx = cs.dir === "right" ? -1.2 : 1.2;
        els.push(el("text", { x: r2(x + sx), y: r2(l.position === "below" ? y + size * 1.05 : l.position === "center" ? y + size * 0.35 : y - 1.4), ...style, "text-anchor": cs.dir === "right" ? "end" : "start" }, null, String(v)));
      } else {
        els.push(el("text", { x: r2(x + 1.5), y: r2(y - 1.5), ...style, "text-anchor": "start" }, null, String(v)));
      }
    });
    root.push(el("g", { id: mkId("node-labels") }, els));
  });

  // pies (ancestral states)
  L("pies").forEach((l) => {
    const res = pieData(l);
    const sc = pieScale(l);
    if (!res || res.type !== "discrete" || !sc) return;
    const els = [];
    geo.nodes.forEach((info) => {
      if (info.tip && !l.tips) return;
      if (info.collapsed) return;
      const probs = res.probs.get(info.node.id); if (!probs) return;
      const [x, y] = nodeXY(info.node.id);
      const slices = [];
      let a = -Math.PI / 2; // start at 12 o'clock
      const R = l.radius;
      const nz = [...probs].map((p, i) => [p, i]).filter(([p]) => p > 1e-6);
      if (nz.length === 1) slices.push(el("circle", { cx: r2(x), cy: r2(y), r: r2(R), fill: sc.fn(res.states[nz[0][1]]), stroke: hex(l.stroke), "stroke-width": l.strokeWidth }));
      else nz.forEach(([p, i]) => {
        const b = a + p * 2 * Math.PI;
        const large = p > 0.5 ? 1 : 0;
        const d = `M${r2(x)},${r2(y)}L${r2(x + R * Math.cos(a))},${r2(y + R * Math.sin(a))}A${r2(R)},${r2(R)} 0 ${large} 1 ${r2(x + R * Math.cos(b))},${r2(y + R * Math.sin(b))}Z`;
        slices.push(el("path", { d, fill: sc.fn(res.states[i]), stroke: hex(l.stroke), "stroke-width": l.strokeWidth, "stroke-linejoin": "round" }));
        a = b;
      });
      els.push(el("g", { id: mkId("pie-node-" + info.node.id) }, slices));
    });
    root.push(el("g", { id: mkId("ancestral-pies-" + (l.column || "imported")) }, els));
  });

  // ancestral values at nodes (points coloured by value, with optional labels)
  L("ancValues").forEach((l) => {
    const d = ancValueData(l); const sc = ancValueScale(l);
    if (!d || !sc) return;
    const back = (v) => (d.log ? Math.pow(10, v) : v);
    const fmtV = (v) => (l.digits != null && l.digits !== "" ? Number(v).toFixed(l.digits) : fmt(v));
    const size = l.fontSize || baseSize * 0.8;
    const els = [];
    geo.nodes.forEach((info) => {
      if (info.collapsed || (info.tip && !l.tips)) return;
      const v = d.values.get(info.node.id); if (v == null || !isFinite(v)) return;
      const [x, y] = nodeXY(info.node.id);
      const g = [];
      if (l.points !== false) g.push(el("circle", { cx: r2(x), cy: r2(y), r: r2(l.size / 2), fill: sc.fn(back(v)), stroke: l.stroke === "none" ? "none" : hex(l.stroke), "stroke-width": l.strokeWidth }));
      if (l.labels && l.labels !== "none") {
        const ci = d.ci.get(info.node.id);
        const txt = fmtV(back(v)) + (l.labels === "valueCI" && ci ? ` [${fmtV(back(ci[0]))}, ${fmtV(back(ci[1]))}]` : "");
        g.push(el("text", { x: r2(x + l.size / 2 + 1.5), y: r2(y - l.size / 2 - 1), ...tf(size, { color: l.labelColor || "#333333" }) }, null, txt));
      }
      els.push(el("g", { id: mkId("anc-node-" + info.node.id) }, g));
    });
    root.push(el("g", { id: mkId("ancestral-values-" + (l.column || l.ancColumn)) }, els));
  });

  // tip points
  L("tipPoints").forEach((l) => {
    const sc = l.colorBy ? scaleFor(l.colorBy) : null;
    const els = [];
    geo.tips.forEach((t) => {
      if (t.collapsed) return;
      const u = tipDepthU(t) + (l.offset || 0);
      const [x, y] = cs.kind === "free" ? freeXY(t.node.id) : P(u, t.pos);
      const fill = sc ? sc.fn(join.map.get(t.node.name)?.[l.colorBy]) : hex(l.fill);
      els.push(shapeEl(l.shape, x, y, l.size, { fill, stroke: l.stroke === "none" ? "none" : hex(l.stroke), "stroke-width": l.strokeWidth }));
    });
    root.push(el("g", { id: mkId("tip-points") }, els));
  });

  // tip labels (+ leaders)
  if (tipLayer) {
    const sc = tipLayer.colorBy ? scaleFor(tipLayer.colorBy) : null;
    const els = []; const leaders = [];
    geo.tips.forEach((t) => {
      const str = tipText.get(t.node.id);
      if (!str) return;
      const color = sc ? sc.fn(join.map.get(t.node.name)?.[tipLayer.colorBy]) : tipLayer.color;
      const style = tf(tipFont, { italic: tipLayer.italic && !t.collapsed, bold: tipLayer.bold, color });
      if (cs.kind === "free") {
        const me = freeXY(t.node.id); const par = freeXY(cs.parentOf.get(t.node.id) ?? t.node.id);
        const ang = Math.atan2(me[1] - par[1], me[0] - par[0]);
        const x = me[0] + Math.cos(ang) * labelOffset, y = me[1] + Math.sin(ang) * labelOffset;
        let rot = ang / DEG, anchor = "start";
        if (Math.cos(ang) < 0) { rot += 180; anchor = "end"; }
        els.push(el("text", { x: r2(x), y: r2(y + tipFont * 0.35), ...style, "text-anchor": anchor, transform: `rotate(${r2(rot)} ${r2(x)} ${r2(y)})` }, null, str));
        return;
      }
      const u = labelStartU(t);
      els.push(textOut(u, t.pos, str, style));
      // clickable area over the label, for the editor
      const meta = nodeMeta.get(t.node.id);
      if (meta) { const h = Math.min(0.45, (t.span[1] - t.span[0]) / 2), w = tipW.get(t.node.id) || 0; meta.labelPoly = [P(u, t.pos - h), P(u + w, t.pos - h), P(u + w, t.pos + h), P(u, t.pos + h)].map((q) => q.map(r2)); }
      if (tipLayer.align && tipLayer.leader !== "none" && U(maxDepth) - tipDepthU(t) > 3) {
        const u0 = tipDepthU(t) + 1.5, u1 = U(maxDepth) + labelOffset - 1.5;
        leaders.push(el("path", { d: "M" + pt(P(u0, t.pos)) + "L" + pt(P(u1, t.pos)), fill: "none", stroke: "#808080", "stroke-width": 0.35, ...(tipLayer.leader === "dotted" ? { "stroke-dasharray": "0.4 1.2", "stroke-linecap": "round" } : {}) }));
      }
    });
    if (leaders.length) root.push(el("g", { id: mkId("tip-label-leaders") }, leaders));
    root.push(el("g", { id: mkId("tip-labels") }, els));
  }

  // ------------------------------------------------ tracks
  const tipsInOrder = geo.tips;
  trackSpecs.forEach((t) => {
    const l = t.layer;
    const u0 = trackCursor + t.offset;
    trackCursor = u0 + t.width;
    rinfo.tracks[l.id] = { u0, width: t.width };
    const els = [];
    if (l.type === "heatmap") {
      t.cols.forEach((col, ci) => {
        const sc = scaleFor(col);
        const ua = u0 + ci * (l.cellWidth + l.gap), ub = ua + l.cellWidth;
        const cells = [];
        tipsInOrder.forEach((tp) => {
          if (tp.collapsed) return;
          const v = join.map.get(tp.node.name)?.[col];
          cells.push(el("path", { d: bandPath(ua, ub, tp.span[0], tp.span[1]), fill: sc.fn(v), stroke: l.border === "none" ? "none" : hex(l.border), "stroke-width": 0.25 }));
        });
        const children = [el("g", { id: mkId("cells-" + col) }, cells)];
        if (l.colnames) {
          const size = baseSize;
          if (cs.kind === "cart") {
            const [x, y] = P((ua + ub) / 2, nSlots);
            const ang = l.colnameAngle || 0;
            if (cs.dir === "right" || cs.dir === "left") {
              if (ang === 0) children.push(el("text", { x: r2(x), y: r2(y + size + 2), ...tf(size, { anchor: "middle" }) }, null, col));
              else children.push(el("text", { x: r2(x + size * 0.35), y: r2(y + 3), ...tf(size, { anchor: "end" }), transform: `rotate(${-ang} ${r2(x + size * 0.35)} ${r2(y + 3)})` }, null, col));
            } else {
              children.push(el("text", { x: r2(x + 3), y: r2(y + size * 0.35), ...tf(size, { anchor: "start" }) }, null, col));
            }
          } else if (cs.kind === "polar" && type === "fan" && (lay.openAngle || 0) >= 4) {
            // label in the opening of the fan, reading along the ring
            const th = angleOf(-0.25);
            const [x, y] = P((ua + ub) / 2, -0.25);
            let a = Math.atan2(Math.cos(th), Math.sin(th)) / DEG; let anchor = "start";
            if (Math.cos(a * DEG) < -1e-9) { a += 180; anchor = "end"; }
            children.push(el("text", { ...tf(size, { anchor }), ...shift(x, y, size, a) }, null, col));
          }
        }
        els.push(el("g", { id: mkId("heatmap-" + col) }, children));
      });
      root.push(el("g", { id: mkId("heatmap") }, els));
      return;
    }
    // bars / dots
    const col = l.column;
    const vals = tipsInOrder.map((tp) => join.map.get(tp.node.name)?.[col]).filter((v) => v != null && !isNaN(v)).map(Number);
    if (!vals.length) return;
    const lo = Math.min(0, ...vals), hiRaw = Math.max(...vals);
    const dom = d3.scaleLinear().domain(l.type === "bars" ? [lo, hiRaw] : d3.extent(vals)).nice(3);
    const [dlo, dhi] = dom.domain();
    if (rinfo.tracks[l.id]) Object.assign(rinfo.tracks[l.id], { dom: [dlo, dhi], ticks: dom.ticks(3) });
    const toU = (v) => u0 + ((v - dlo) / ((dhi - dlo) || 1)) * l.width;
    const sc = l.colorBy ? scaleFor(l.colorBy) : null;
    const marks = [];
    tipsInOrder.forEach((tp) => {
      if (tp.collapsed) return;
      const v = join.map.get(tp.node.name)?.[col];
      if (v == null || isNaN(v)) return;
      const fill = sc ? sc.fn(join.map.get(tp.node.name)?.[l.colorBy]) : hex(l.fill);
      if (l.type === "bars") {
        const h = (tp.span[1] - tp.span[0]) * (1 - (l.barHeight ?? 0.7)) / 2;
        const a = toU(Math.min(0, v) < dlo ? dlo : Math.min(0, Number(v))), b = toU(Math.max(0, Number(v)));
        marks.push(el("path", { d: bandPath(Math.min(a, b), Math.max(a, b), tp.span[0] + h, tp.span[1] - h), fill, stroke: "none" }));
      } else {
        const [x, y] = P(toU(Number(v)), tp.pos);
        if (l.stem) marks.push(el("path", { d: "M" + pt(P(u0, tp.pos)) + "L" + pt([x, y]), stroke: "#999999", "stroke-width": 0.4, fill: "none" }));
        marks.push(el("circle", { cx: r2(x), cy: r2(y), r: r2(l.size / 2), fill, stroke: "none" }));
      }
    });
    const children = [el("g", { id: mkId("marks-" + col) }, marks)];
    if (cs.kind === "cart" && (cs.dir === "right" || cs.dir === "left") && (l.axis || l.title)) {
      const ax = []; const yb = P(0, nSlots)[1] + 2;
      if (l.axis) {
        const xa = P(toU(dlo), 0)[0], xb = P(toU(dhi), 0)[0];
        ax.push(el("path", { d: `M${r2(xa)},${r2(yb)}H${r2(xb)}`, stroke: "#000000", "stroke-width": 0.4, fill: "none" }));
        dom.ticks(3).forEach((tv) => {
          const x = P(toU(tv), 0)[0];
          ax.push(el("path", { d: `M${r2(x)},${r2(yb)}V${r2(yb + 2)}`, stroke: "#000000", "stroke-width": 0.4, fill: "none" }));
          ax.push(el("text", { x: r2(x), y: r2(yb + 2.5 + baseSize * 0.85), ...tf(baseSize * 0.85, { anchor: "middle" }) }, null, fmt(tv)));
        });
      }
      if (l.title) {
        const x = (P(u0, 0)[0] + P(u0 + l.width, 0)[0]) / 2;
        ax.push(el("text", { x: r2(x), y: r2(yb + (l.axis ? 3 + baseSize * 2 : baseSize + 1)), ...tf(baseSize, { anchor: "middle" }) }, null, col));
      }
      children.push(el("g", { id: mkId("axis-" + col) }, ax));
    }
    if (cs.kind === "cart" && l.type === "bars") {
      // zero line
      const [x0a, y0a] = P(toU(Math.max(dlo, 0)), 0), [x0b, y0b] = P(toU(Math.max(dlo, 0)), nSlots);
      children.push(el("path", { d: `M${r2(x0a)},${r2(y0a)}L${r2(x0b)},${r2(y0b)}`, stroke: "#000000", "stroke-width": 0.3, fill: "none" }));
    }
    root.push(el("g", { id: mkId(l.type + "-" + col) }, children));
  });

  // ------------------------------------------------ clade labels
  const cladeEndU = new Map(); // nodeId -> where its clade label's text ends (silhouettes go after it)
  if (cladeLayers.length && cs.kind !== "free") {
    const els = [];
    const baseU = Math.max(labelsEndU, trackCursor);
    cladeLayers.forEach((c) => {
      const l = c.layer;
      const before = levelW.slice(0, c.level).reduce((s, w) => s + w, 0);
      let uBar;
      if (l.align || c.level > 0) uBar = baseU + before + l.offset;
      else {
        const tipsIn = geo.tips.filter((t) => t.span[0] >= c.span[0] - 1e-9 && t.span[1] <= c.span[1] + 1e-9);
        uBar = Math.max(...tipsIn.map((t) => (tipLayer ? labelEndU(t) : tipDepthU(t)))) + l.offset;
      }
      rinfo.clades[l.id] = uBar;
      if (l.nodeId != null) cladeEndU.set(l.nodeId, Math.max(cladeEndU.get(l.nodeId) || 0, uBar + l.barWidth / 2 + l.textOffset + (l.rotate ? c.size * 1.2 : textWidth(l.text, c.size, font, l.italic, l.bold))));
      const pad = 0.15;
      const pa = c.span[0] + pad, pb = c.span[1] - pad;
      const children = [];
      children.push(el("path", { d: "M" + pt(P(uBar, pa)) + arcTo(uBar, pa, pb), fill: "none", stroke: hex(l.color), "stroke-width": l.barWidth, "stroke-linecap": "butt" }));
      const st = tf(c.size, { italic: l.italic, bold: l.bold, color: l.color });
      children.push(textAlong(uBar + l.barWidth / 2 + l.textOffset, (pa + pb) / 2, l.text, st, { rotate: l.rotate }));
      els.push(el("g", { id: mkId("clade-label-" + l.text) }, children));
    });
    root.push(el("g", { id: mkId("clade-labels") }, els));
  }

  // ------------------------------------------------ notes (phyloScope 1's node notes)
  const NOTE_COLORS = [["#FEF9C3", "#D97706", "#78350F"], ["#DCFCE7", "#16A34A", "#14532D"], ["#DBEAFE", "#2563EB", "#1E3A8A"], ["#FCE7F3", "#DB2777", "#831843"], ["#EDE9FE", "#7C3AED", "#3B0764"]];
  if (S.notes?.show !== false && S.notes?.items) {
    const els = [];
    const size = baseSize * 0.85;
    Object.entries(S.notes.items).forEach(([id, note]) => {
      const n = Number(id);
      if (!note?.text || (cs.kind !== "free" && !geo.nodes.has(n)) || (cs.kind === "free" && !cs.xy.has(n))) return;
      const [x, y] = nodeXY(n);
      const [fill, stroke, color] = NOTE_COLORS[note.color || 0] || NOTE_COLORS[0];
      const text = String(note.text).slice(0, 120);
      const tw = textWidth(text, size, font) + 5, th = size + 3;
      const bx = x + 3, by = y - 3 - th;
      els.push(el("g", { id: mkId("note-" + text.slice(0, 20)) }, [
        el("rect", { x: r2(bx), y: r2(by), width: r2(tw), height: r2(th), rx: 1.5, fill, stroke, "stroke-width": 0.4 }),
        el("text", { x: r2(bx + 2.5), y: r2(by + th - 2.2), ...tf(size, { color }) }, null, text),
      ]));
    });
    if (els.length) root.push(el("g", { id: mkId("notes") }, els));
  }

  // ------------------------------------------------ silhouettes
  const silMeta = [];
  let freeLeft = 0;
  const silLayers = L("silhouette").filter((l) => l.image);
  if (silLayers.length) {
    const els = [];
    const alignedU = Math.max(labelsEndU, trackCursor) + cladeW0 + 4;
    silLayers.forEach((l) => {
      const im = l.image;
      const [vx, vy, vw, vh] = im.viewBox;
      const h = Math.max(1, l.height), s = h / vh, w = vw * s;
      const alongU = vertical ? h : w; // extent along the depth axis
      let cx = null, cy = null;
      // attached to a node that is hidden inside a collapsed clade (or gone): nothing to attach to
      if (l.anchor !== "free" && l.nodeId != null && !(cs.kind === "free" ? cs.xy.has(l.nodeId) : geo.nodes.has(l.nodeId))) return;
      if (l.anchor !== "free" && cs.kind !== "free" && l.nodeId != null && geo.nodes.has(l.nodeId)) {
        const info = geo.nodes.get(l.nodeId);
        if (l.place === "node") {
          const [x, y] = nodeXY(l.nodeId); cx = x; cy = y - h / 2 - 2;
        } else {
          const tipsIn = info.tip ? [info] : cladeTips(info);
          const u0 = l.place === "aligned" ? alignedU
            : cladeEndU.has(l.nodeId) ? cladeEndU.get(l.nodeId) + 4
              : Math.max(...tipsIn.map((t) => (tipLayer ? labelEndU(t) : tipDepthU(t)))) + 4;
          [cx, cy] = P(u0 + alongU / 2, info.tip ? info.pos : (info.span[0] + info.span[1]) / 2);
        }
        cx += l.offsetX || 0; cy += l.offsetY || 0;
      } else if (l.anchor !== "free" && cs.kind === "free" && l.nodeId != null && cs.xy.has(l.nodeId)) {
        const [x, y] = freeXY(l.nodeId); cx = x + (l.offsetX || 0) + w / 2 + 4; cy = y + (l.offsetY || 0);
      } else {
        // free placement: page coordinates of the centre; by default in the top-left corner, which is usually empty
        if (l.x == null) { cx = m + w / 2 + 4 + freeLeft; freeLeft += w + 6; } else cx = l.x;
        cy = l.y ?? (m + h / 2);
      }
      const sx = (l.flipX ? -1 : 1) * s, sy = (l.flipY ? -1 : 1) * s;
      const tr = `translate(${r2(cx)} ${r2(cy)})` + (l.rotate ? ` rotate(${r2(l.rotate)})` : "") + ` scale(${+sx.toPrecision(6)} ${+sy.toPrecision(6)}) translate(${r2(-vx - vw / 2)} ${r2(-vy - vh / 2)})`;
      const strokeOn = l.stroke && l.stroke !== "none" && l.strokeWidth > 0;
      const paint = (a) => ({
        fill: a["data-white"] ? "#FFFFFF" : hex(l.fill),
        ...(strokeOn && !a["data-white"] ? { stroke: hex(l.stroke), "stroke-width": +(l.strokeWidth / s).toPrecision(5), "stroke-linejoin": "round" } : { stroke: "none" }),
      });
      const conv = (n) => (n.t === "g"
        ? el("g", { ...n.a }, (n.c || []).map(conv))
        : el(n.t, { ...Object.fromEntries(Object.entries(n.a).filter(([k]) => k !== "data-white")), ...paint(n.a) }));
      els.push(el("g", { id: mkId("silhouette-" + (im.name || "image")), transform: tr, ...(l.opacity < 1 ? { opacity: l.opacity } : {}) }, im.shapes.map(conv)));
      // axis-aligned box for the editor's drag handles (rotation ignored for simplicity)
      const rad = (l.rotate || 0) * DEG; const bw = Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad)), bh = Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad));
      silMeta.push({ id: l.id, cx, cy, box: [cx - bw / 2, cy - bh / 2, bw, bh] });
    });
    root.push(el("g", { id: mkId("silhouettes") }, els));
  }

  // ------------------------------------------------ text boxes (free text placed anywhere on the page)
  let textTop = 0;
  L("textBox").forEach((l) => {
    const fam = l.font && l.font in FONTS ? l.font : font;
    const size = l.fontSize || baseSize, lh = size * (l.lineHeight || 1.25), pad = Math.max(0, l.padding ?? 3);
    const tw = (str) => textWidth(str, size, fam, l.italic, l.bold);
    // lines: the user's own line breaks, wrapped to the box width when one is set
    const lines = [];
    String(l.text ?? "").split("\n").forEach((para) => {
      if (!(l.width > 0)) { lines.push(para); return; }
      const maxW = Math.max(10, l.width - 2 * pad);
      let cur = "";
      para.split(/\s+/).filter(Boolean).forEach((word) => {
        const t = cur ? cur + " " + word : word;
        if (cur && tw(t) > maxW) { lines.push(cur); cur = word; } else cur = t;
      });
      lines.push(cur);
    });
    const textW = Math.max(0, ...lines.map(tw));
    const bw = l.width > 0 ? l.width : textW + 2 * pad, bh = lines.length * lh + 2 * pad - (lh - size) ;
    const x = l.x ?? m, y = l.y ?? (m + textTop);
    if (l.x == null && l.y == null) textTop += bh + 4;
    const kids = [];
    const hasFill = l.fill && l.fill !== "none", hasStroke = l.stroke && l.stroke !== "none" && l.strokeWidth > 0;
    if (hasFill || hasStroke) {
      const r = Math.max(0, Math.min(l.radius || 0, bw / 2, bh / 2));
      const d = r > 0
        ? `M${r2(x + r)} ${r2(y)}H${r2(x + bw - r)}A${r2(r)} ${r2(r)} 0 0 1 ${r2(x + bw)} ${r2(y + r)}V${r2(y + bh - r)}A${r2(r)} ${r2(r)} 0 0 1 ${r2(x + bw - r)} ${r2(y + bh)}H${r2(x + r)}A${r2(r)} ${r2(r)} 0 0 1 ${r2(x)} ${r2(y + bh - r)}V${r2(y + r)}A${r2(r)} ${r2(r)} 0 0 1 ${r2(x + r)} ${r2(y)}Z`
        : `M${r2(x)} ${r2(y)}H${r2(x + bw)}V${r2(y + bh)}H${r2(x)}Z`;
      kids.push(el("path", { d, fill: hasFill ? hex(l.fill) : "none", ...(hasStroke ? { stroke: hex(l.stroke), "stroke-width": l.strokeWidth, "stroke-linejoin": "round" } : { stroke: "none" }) }));
    }
    const anchor = l.align === "center" ? "middle" : l.align === "right" ? "end" : "start";
    const tx = l.align === "center" ? x + bw / 2 : l.align === "right" ? x + bw - pad : x + pad;
    lines.forEach((line, i) => {
      if (!line) return;
      kids.push(el("text", { x: r2(tx), y: r2(y + pad + size * 0.8 + i * lh), ...tf(size, { italic: l.italic, bold: l.bold, color: l.color, anchor }), "font-family": FONTS[fam].css }, null, line));
    });
    root.push(el("g", { id: mkId("text-" + String(l.text || "box").slice(0, 24)), ...(l.opacity < 1 ? { opacity: l.opacity } : {}) }, kids));
    silMeta.push({ id: l.id, cx: x, cy: y, box: [x, y, bw, bh], kind: "text", lines });
  });

  // ------------------------------------------------ time axis / scale bar / geo
  let bottomY = cs.contentBottom + 2;
  if (axisLayer && timeOf && cs.kind === "cart") {
    const t0 = timeOf(axisStartDepth), t1 = timeOf(maxDepth);
    const ticks = d3.scaleLinear().domain([Math.min(t0, t1), Math.max(t0, t1)]).nice(axisLayer.ticks || 5).ticks(axisLayer.ticks || 5)
      .filter((t) => t >= Math.min(t0, t1) - 1e-9 && t <= Math.max(t0, t1) + 1e-9);
    const ax = [];
    if (!vertical) {
      const geoTop = bottomY;
      if (geoLayer && axisLayer.mode !== "distance") bottomY += geoH;
      const y = bottomY;
      const xa = P(U(axisStartDepth), 0)[0], xb = P(U(maxDepth), 0)[0];
      ax.push(el("path", { d: `M${r2(Math.min(xa, xb))},${r2(y)}H${r2(Math.max(xa, xb))}`, stroke: "#000000", "stroke-width": 0.5, fill: "none" }));
      ticks.forEach((tv) => {
        const x = P(U(depthAtTime(tv)), 0)[0];
        ax.push(el("path", { d: `M${r2(x)},${r2(y)}V${r2(y + 2.5)}`, stroke: "#000000", "stroke-width": 0.5, fill: "none" }));
        ax.push(el("text", { x: r2(x), y: r2(y + 3.2 + baseSize * 0.9), ...tf(baseSize, { anchor: "middle" }) }, null, fmt(tv)));
      });
      if (axisLayer.label) ax.push(el("text", { x: r2((xa + xb) / 2), y: r2(y + 5 + baseSize * 2.1), ...tf(baseSize, { anchor: "middle" }) }, null, axisLayer.label));
      root.push(el("g", { id: mkId("time-axis") }, ax));
      if (geoLayer && axisLayer.mode !== "distance") root.push(geoBars(geoTop, t0, t1));
      bottomY = Math.max(y + axisH, cs.contentBottom + heatColnameH);
    } else {
      const x = cs.x0 - 2; // axis to the left of the tree
      const ya = P(U(axisStartDepth), 0)[1], yb = P(U(maxDepth), 0)[1];
      ax.push(el("path", { d: `M${r2(x)},${r2(Math.min(ya, yb))}V${r2(Math.max(ya, yb))}`, stroke: "#000000", "stroke-width": 0.5, fill: "none" }));
      ticks.forEach((tv) => {
        const y = P(U(depthAtTime(tv)), 0)[1];
        ax.push(el("path", { d: `M${r2(x)},${r2(y)}H${r2(x - 2.5)}`, stroke: "#000000", "stroke-width": 0.5, fill: "none" }));
        ax.push(el("text", { x: r2(x - 3.5), y: r2(y + baseSize * 0.35), ...tf(baseSize, { anchor: "end" }) }, null, fmt(tv)));
      });
      root.push(el("g", { id: mkId("time-axis") }, ax));
    }
  } else if (axisLayer && timeOf && cs.kind === "polar") {
    // radial axis along the start angle with rings already drawn as grid
    const ax = [];
    const t0 = timeOf(rootEdgeUnits), t1 = timeOf(maxDepth);
    const ticks = d3.scaleLinear().domain([Math.min(t0, t1), Math.max(t0, t1)]).nice(axisLayer.ticks || 5).ticks(axisLayer.ticks || 5);
    const pAxis = type === "fan" ? -0.4 : -0.0;
    ax.push(el("path", { d: "M" + pt(P(U(rootEdgeUnits), pAxis)) + "L" + pt(P(U(maxDepth), pAxis)), stroke: "#000000", "stroke-width": 0.5, fill: "none" }));
    ticks.forEach((tv) => {
      const u = U(depthAtTime(tv)); if (u < -1e-6 || u > U(maxDepth) + 1e-6) return;
      const [x, y] = P(u, pAxis);
      const th = angleOf(pAxis);
      const nx = Math.sin(th) * 2.5, ny = Math.cos(th) * 2.5;
      ax.push(el("path", { d: `M${r2(x)},${r2(y)}L${r2(x + nx)},${r2(y + ny)}`, stroke: "#000000", "stroke-width": 0.5, fill: "none" }));
      ax.push(el("text", { x: r2(x + nx * 2.4), y: r2(y + ny * 2.4 + baseSize * 0.35), ...tf(baseSize * 0.85, { anchor: "middle" }) }, null, fmt(tv)));
    });
    root.push(el("g", { id: mkId("time-axis") }, ax));
  }
  if (scaleBarLayer && !axisLayer && cs.kind !== "polar") {
    const unitsPerPt = cs.kind === "free" ? 1 / cs.s : 1 / cs.kx;
    const target = (maxDepth - rootEdgeUnits) / 5 || 1;
    const len = scaleBarLayer.length || d3.tickStep(0, target * 2, 2) || target;
    const wpt = len / unitsPerPt;
    const x0 = m, y = (cs.kind === "free" ? cs.contentBottom : Math.max(bottomY, cs.contentBottom + heatColnameH)) + 4;
    root.push(el("g", { id: mkId("scale-bar") }, [
      el("path", { d: `M${r2(x0)},${r2(y)}H${r2(x0 + wpt)}`, stroke: "#000000", "stroke-width": scaleBarLayer.width, fill: "none" }),
      el("text", { x: r2(x0 + wpt / 2), y: r2(y + baseSize + 2), ...tf(baseSize, { anchor: "middle" }) }, null, scaleBarLayer.label || fmt(len)),
    ]));
  }

  function geoBars(y0, t0, t1) {
    const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
    const rows = [];
    geoLayer.levels.forEach((lvl, li) => {
      const y = y0 + li * geoLayer.height;
      const boxes = [];
      (GEO[lvl] || []).forEach(([name, abbr, a0, a1, col]) => {
        const s = Math.max(Math.min(a0, a1), lo), e = Math.min(Math.max(a0, a1), hi);
        if (e <= s) return;
        const xa = P(U(depthAtTime(e)), 0)[0], xb = P(U(depthAtTime(s)), 0)[0];
        const x = Math.min(xa, xb), w = Math.abs(xb - xa);
        const kids = [el("rect", { x: r2(x), y: r2(y), width: r2(w), height: r2(geoLayer.height), fill: hex(col), stroke: "#000000", "stroke-width": 0.3 })];
        const fs = Math.min(baseSize * 0.85, geoLayer.height * 0.75);
        let lab = null;
        if (geoLayer.labels !== "none") {
          if ((geoLayer.labels === "auto" || geoLayer.labels === "full") && textWidth(name, fs, font) + 2 < w) lab = name;
          else if (geoLayer.labels !== "full" && textWidth(abbr, fs, font) + 1 < w) lab = abbr;
        }
        if (lab) kids.push(el("text", { x: r2(x + w / 2), y: r2(y + geoLayer.height / 2 + fs * 0.35), ...tf(fs, { anchor: "middle" }) }, null, lab));
        boxes.push(el("g", { id: mkId(name) }, kids));
      });
      rows.push(el("g", { id: mkId("geo-" + lvl) }, boxes));
    });
    return el("g", { id: mkId("geological-timescale") }, rows);
  }

  // ------------------------------------------------ legends
  if (showLegend) {
    const els = [];
    if (legendPos === "right") {
      let y = m;
      const x = W - m - legendColW;
      legendBlocks.forEach((b) => { els.push(b.draw(x, y)); y += b.h + 8; });
    } else {
      let x = m; const y = H - m - legendRowH();
      legendBlocks.forEach((b) => { els.push(b.draw(x, y)); x += b.w + 14; });
    }
    root.push(el("g", { id: mkId("legends") }, els));
  }

  function buildLegend(desc) {
    const fs = legendFont;
    const sw = fs * 1.15; // swatch size
    const lineH = fs * 1.45;
    if (desc.custom === "support") {
      const l = desc.layer;
      const items = [...l.thresholds].sort((a, b) => b.min - a.min);
      const title = "Support";
      const w = Math.max(textWidth(title, fs, font, false, true), ...items.map((t) => sw + 4 + textWidth(t.label || ">= " + t.min, fs, font)));
      const h = fs * 1.4 + items.length * lineH;
      return { w, h, draw: (x, y) => el("g", { id: mkId("legend-support") }, [
        el("text", { x: r2(x), y: r2(y + fs), ...tf(fs, { bold: true }) }, null, title),
        ...items.map((t, i) => {
          const yy = y + fs * 1.4 + i * lineH;
          return el("g", { id: mkId("legend-item-" + (t.label || t.min)) }, [shapeEl(l.shape, x + sw / 2, yy + sw / 2, Math.min(sw, l.size * 1.2), { fill: hex(t.fill), stroke: l.stroke === "none" ? "none" : hex(l.stroke), "stroke-width": l.strokeWidth }),
            el("text", { x: r2(x + sw + 4), y: r2(yy + sw / 2 + fs * 0.35), ...tf(fs) }, null, t.label || ">= " + t.min)]);
        })]) };
    }
    if (desc.custom === "highlight") {
      const l = desc.layer;
      const w = sw + 4 + textWidth(l.label, fs, font);
      return { w, h: lineH, draw: (x, y) => el("g", { id: mkId("legend-" + l.label) }, [
        el("rect", { x: r2(x), y: r2(y), width: r2(sw), height: r2(sw), fill: hex(l.fill), "fill-opacity": l.style === "branches" ? 1 : l.opacity, stroke: "none" }),
        el("text", { x: r2(x + sw + 4), y: r2(y + sw / 2 + fs * 0.35), ...tf(fs) }, null, l.label)]) };
    }
    const sc = desc.scale;
    const title = sc.title;
    if (sc.type === "continuous") {
      const barH = fs * 6, barW = sw;
      const labels = sc.ticks.map((t) => fmt(t));
      const w = Math.max(textWidth(title, fs, font, false, true), barW + 4 + Math.max(0, ...labels.map((s) => textWidth(s, fs, font))));
      const h = fs * 1.4 + barH + fs * 0.5;
      return { w, h, draw: (x, y) => {
        const gid = mkId("legend-gradient-" + title);
        const y0 = y + fs * 1.4;
        const inv = (t) => (sc.log ? Math.pow(10, Math.log10(sc.max) - t * (Math.log10(sc.max) - Math.log10(sc.min))) : sc.max - t * (sc.max - sc.min));
        const stops = d3.range(0, 1.0001, 0.1).map((t) => el("stop", { offset: r2(t), "stop-color": sc.fn(inv(t)) }));
        const kids = [
          el("text", { x: r2(x), y: r2(y + fs), ...tf(fs, { bold: true }) }, null, title),
          el("defs", {}, [el("linearGradient", { id: gid, x1: "0", y1: "0", x2: "0", y2: "1" }, stops)]),
          el("rect", { x: r2(x), y: r2(y0), width: r2(barW), height: r2(barH), fill: `url(#${gid})`, stroke: "none" }),
        ];
        sc.ticks.forEach((t) => {
          const yy = y0 + barH * (1 - sc.pos(t));
          kids.push(el("path", { d: `M${r2(x + barW)},${r2(yy)}h1.5`, stroke: "#000000", "stroke-width": 0.4, fill: "none" }));
          kids.push(el("text", { x: r2(x + barW + 4), y: r2(yy + fs * 0.35), ...tf(fs) }, null, fmt(t)));
        });
        return el("g", { id: mkId("legend-" + title) }, kids);
      } };
    }
    // one legend entry per display label and colour (two categories given the same label and colour share an entry)
    const seen = new Set();
    const levels = sc.levels.filter((lv) => { const k = sc.labelOf(lv) + "|" + sc.map[lv]; if (seen.has(k)) return false; seen.add(k); return true; });
    const w = Math.max(textWidth(title, fs, font, false, true), sw + 4 + Math.max(0, ...levels.map((s) => textWidth(sc.labelOf(s), fs, font))));
    const h = fs * 1.4 + levels.length * lineH;
    return { w, h, draw: (x, y) => el("g", { id: mkId("legend-" + title) }, [
      el("text", { x: r2(x), y: r2(y + fs), ...tf(fs, { bold: true }) }, null, title),
      ...levels.map((lv, i) => {
        const yy = y + fs * 1.4 + i * lineH;
        const sw2 = desc.shape === "line"
          ? el("path", { d: `M${r2(x)},${r2(yy + sw / 2)}h${r2(sw)}`, stroke: sc.map[lv], "stroke-width": Math.max(1.5, br.width * 2), fill: "none" })
          : shapeEl(desc.shape === "circle" ? "circle" : "square", x + sw / 2, yy + sw / 2, sw, { fill: sc.map[lv], stroke: "none" });
        return el("g", { id: mkId("legend-item-" + sc.labelOf(lv)) }, [sw2, el("text", { x: r2(x + sw + 4), y: r2(yy + sw / 2 + fs * 0.35), ...tf(fs) }, null, sc.labelOf(lv))]);
      })]) };
  }

  const bg = S.page.background && S.page.background !== "none" ? [el("rect", { id: mkId("page-background"), x: 0, y: 0, width: r2(W), height: r2(H), fill: hex(S.page.background) })] : [];
  const scene = el("g", { id: "figure" }, [...bg, ...root]);
  return {
    scene, width: W, height: H, nodeMeta, silhouettes: silMeta,
    stats: { tips: geo.tips.length, matched: join.matched, total: join.total, unmatched: join.unmatched },
    asr: { branch: branchASR },
    // geometry summary for the R code export (page points <-> tree units)
    geom: {
      kind: cs.kind, dir: cs.dir, kx: cs.kx, ky: cs.ky, x0: cs.x0, y0: cs.y0, uSpan: cs.uSpan, cx: cs.cx, cy: cs.cy, r0: cs.r0, start: cs.start, span: cs.span,
      maxDepth, nSlots, rootEdgeUnits, preRoot, tipFont, hpdKey, ...rinfo,
      tips: geo.tips.map((t) => ({ id: t.node.id, name: t.node.name, pos: t.pos, collapsed: t.collapsed })),
    },
  };
}

function treeKey(tree) {
  // cheap structural key for caches
  let s = 0; let k = 0;
  walk(tree, (n) => { k++; s = (s * 31 + n.id * 7 + (n.children?.length || 0) + Math.round((n.length || 0) * 1e6)) % 2147483647; });
  return k + ":" + s;
}

export { mrcaByNames };
