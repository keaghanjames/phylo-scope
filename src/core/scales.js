import * as d3 from "d3";

export const SEQUENTIAL = {
  viridis: d3.interpolateViridis, magma: d3.interpolateMagma, inferno: d3.interpolateInferno,
  plasma: d3.interpolatePlasma, cividis: d3.interpolateCividis, turbo: d3.interpolateTurbo,
  Blues: d3.interpolateBlues, Greens: d3.interpolateGreens, Greys: d3.interpolateGreys,
  Oranges: d3.interpolateOranges, Purples: d3.interpolatePurples, Reds: d3.interpolateReds,
  YlOrRd: d3.interpolateYlOrRd, YlGnBu: d3.interpolateYlGnBu,
  RdBu: (t) => d3.interpolateRdBu(1 - t), BrBG: d3.interpolateBrBG, PiYG: d3.interpolatePiYG,
  PuOr: d3.interpolatePuOr, Spectral: (t) => d3.interpolateSpectral(1 - t),
};

export const QUALITATIVE = {
  "Okabe-Ito": ["#E69F00", "#56B4E9", "#009E73", "#F0E442", "#0072B2", "#D55E00", "#CC79A7", "#000000"],
  Tableau: ["#4E79A7", "#F28E2B", "#E15759", "#76B7B2", "#59A14F", "#EDC948", "#B07AA1", "#FF9DA7", "#9C755F", "#BAB0AC"],
  Set2: d3.schemeSet2, Dark2: d3.schemeDark2, Set1: d3.schemeSet1, Paired: d3.schemePaired,
  Pastel1: d3.schemePastel1, Accent: d3.schemeAccent,
  Greyscale: ["#000000", "#555555", "#999999", "#CCCCCC", "#FFFFFF"],
};

export const hex = (c) => { const x = d3.color(c); return x ? x.formatHex() : "#000000"; };

// Pull hex colours out of any text: "#E69F00, 56B4E9", one per line, or a coolors.co link ("…/264653-2a9d8f")
export function parseHexList(text) {
  const out = [];
  String(text || "").replace(/#?\b([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g, (m, h) => {
    const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
    out.push("#" + full.toUpperCase()); return m;
  });
  return out;
}

// A column's scale settings with the figure's own colour schemes filled in:
// "custom:Name" palettes, and the scheme chosen for all categories when a column has none.
export function scaleCfg(S, key) {
  const c = { ...(S?.scales?.[key] || {}) };
  const find = (n) => (S?.palettes || []).find((p) => p.name === n && p.colors?.length);
  if (typeof c.palette === "string" && c.palette.startsWith("custom:")) {
    const p = find(c.palette.slice(7)); if (p) c.paletteColors = p.colors;
  } else if (!c.palette && S?.defaultPalette) {
    const p = find(S.defaultPalette); if (p) c.defaultColors = p.colors;
  }
  return c;
}

// Build a colour scale for a data column.
// cfg: { palette, reverse, min, max, levels (ordered categories), colors: {level: hex}, na }
export function makeColorScale(values, type, cfg = {}) {
  const na = cfg.na || "#D9D9D9";
  if (type === "continuous") {
    const log = !!cfg.log;
    const nums = values.filter((v) => v != null && !isNaN(v) && (!log || Number(v) > 0)).map(Number);
    let min = cfg.min ?? Math.min(...nums); let max = cfg.max ?? Math.max(...nums);
    if (!isFinite(min)) { min = log ? 1 : 0; max = log ? 10 : 1; }
    if (min === max) { max = log ? min * 10 : min + 1; }
    const tr = log ? (v) => Math.log10(v) : (v) => v;
    const a = tr(min), b = tr(max);
    const interp = cfg.paletteColors?.length >= 2 ? d3.interpolateRgbBasis(cfg.paletteColors) : SEQUENTIAL[cfg.palette || "viridis"] || SEQUENTIAL.viridis;
    const pos = (v) => Math.max(0, Math.min(1, (tr(Number(v)) - a) / (b - a)));
    const f = (v) => {
      if (v == null || isNaN(v) || (log && Number(v) <= 0)) return na;
      let t = pos(v);
      if (cfg.reverse) t = 1 - t;
      return hex(interp(t));
    };
    const decades = log ? Math.log10(max / min) : 0;
    const lead = (t) => Math.round(t / Math.pow(10, Math.floor(Math.log10(t) + 1e-9)));
    const ticks = log
      ? d3.scaleLog().domain([min, max]).ticks(6).filter((t) => t >= min * (1 - 1e-9) && t <= max * (1 + 1e-9) && (decades >= 1.6 ? lead(t) === 1 : [1, 2, 5].includes(lead(t))))
      : d3.scaleLinear().domain([min, max]).nice(4).ticks(4).filter((t) => t >= min - 1e-12 && t <= max + 1e-12);
    return { type, fn: f, pos, min, max, log, palette: cfg.palette || "viridis", reverse: !!cfg.reverse, na,
      ticks: ticks.length > 6 ? ticks.filter((_, i) => i % Math.ceil(ticks.length / 5) === 0) : ticks };
  }
  const present = [];
  values.forEach((v) => { if (v != null && !present.includes(String(v))) present.push(String(v)); });
  const levels = cfg.levels && cfg.levels.length ? cfg.levels.filter((l) => present.includes(l)).concat(present.filter((p) => !cfg.levels.includes(p))) : present.sort(naturalCompare);
  const pal = cfg.paletteColors?.length ? cfg.paletteColors : cfg.defaultColors?.length ? cfg.defaultColors : QUALITATIVE[cfg.palette || "Okabe-Ito"] || QUALITATIVE["Okabe-Ito"];
  const map = {};
  levels.forEach((l, i) => { map[l] = cfg.colors?.[l] || pal[i % pal.length]; });
  // display labels for categories (the data keep their original values)
  const labels = cfg.labels || {};
  const labelOf = (v) => (v == null ? "NA" : (labels[String(v)] ?? "").trim() || String(v));
  return { type: "discrete", fn: (v) => (v == null ? na : map[String(v)] || na), levels, map, labelOf, palette: cfg.palette || "Okabe-Ito", na };
}

export function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

// Numeric formatting for axes / labels
export function fmt(v, digits = null) {
  if (v == null || isNaN(v)) return "";
  if (digits != null) return Number(v).toFixed(digits);
  const a = Math.abs(v);
  if (a === 0) return "0";
  if (a >= 1e6 || a < 0.001) return d3.format(".2~e")(v);
  if (a >= 1000) return d3.format(",.0f")(v);
  return d3.format(".3~g")(v);
}
