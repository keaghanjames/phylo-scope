// Default figure specification and layer factories.
let uid = 0;
export const newId = (p = "L") => `${p}${Date.now().toString(36)}${(uid++).toString(36)}`;

export const LAYER_TYPES = {
  tipLabels: { name: "Tip labels", defaults: { italic: true, bold: false, underscores: true, fontSize: null, color: "#000000", colorBy: null, offset: 2, align: false, leader: "dotted", labelColumn: null } },
  nodeLabels: { name: "Node labels", defaults: { source: "support", annotationKey: "", fontSize: null, color: "#333333", decimals: null, min: null, max: null, percent: false, position: "above" } },
  supportSymbols: { name: "Support symbols", defaults: { key: "auto", size: 3.2, shape: "circle", stroke: "#000000", strokeWidth: 0.4, thresholds: [{ min: 0.95, fill: "#000000", label: "0.95–1" }, { min: 0.7, fill: "#9E9E9E", label: "0.70–0.95" }], percentScale: "auto", legend: true } },
  tipPoints: { name: "Tip points", defaults: { shape: "circle", size: 3, fill: "#000000", colorBy: null, stroke: "none", strokeWidth: 0.3, offset: 0 } },
  nodePoints: { name: "Node points", defaults: { shape: "circle", size: 2.5, fill: "#000000", colorBy: null, stroke: "none", strokeWidth: 0.3, includeRoot: true } },
  highlight: { name: "Clade highlight", defaults: { nodeId: null, fill: "#56B4E9", opacity: 0.25, style: "rect", extend: "labels", label: "", legend: false } },
  cladeLabel: { name: "Clade label", defaults: { nodeId: null, tips: null, text: "Clade", color: "#000000", fontSize: null, italic: false, bold: false, barWidth: 1, offset: 6, textOffset: 3, align: true, rotate: false, level: "auto" } },
  heatmap: { name: "Heatmap", defaults: { columns: [], cellWidth: 8, gap: 0.6, offset: 4, colnames: true, colnameAngle: 90, border: "none", shared: false } },
  bars: { name: "Bar chart", defaults: { column: null, width: 50, offset: 4, fill: "#555555", colorBy: null, barHeight: 0.7, axis: true, title: true } },
  dots: { name: "Dot plot", defaults: { column: null, width: 50, offset: 4, size: 2.5, fill: "#000000", colorBy: null, axis: true, title: true, stem: false } },
  pies: { name: "Ancestral states (pies)", defaults: { column: null, radius: 4, tips: false, stroke: "#FFFFFF", strokeWidth: 0.3, minPie: 0 } },
  hpd: { name: "Node age bars (HPD)", defaults: { key: "auto", color: "#4E79A7", width: 3.5, opacity: 0.55 } },
  taxaLinks: { name: "Taxa links", defaults: { links: [], color: "#D55E00", width: 0.8, curvature: 0.5, opacity: 0.8, dashed: false } },
  timeAxis: { name: "Time axis", defaults: { mode: "time", rootAge: null, label: "Time (Ma)", ticks: 5, grid: "none", gridColor: "#DDDDDD" } },
  scaleBar: { name: "Scale bar", defaults: { length: null, label: "", width: 0.6 } },
  geoScale: { name: "Geological timescale", defaults: { levels: ["epoch", "period"], height: 9, labels: "auto", bands: false, bandOpacity: 0.12 } },
};

export function makeLayer(type, props = {}) {
  const def = LAYER_TYPES[type];
  return { id: newId(), type, visible: true, ...structuredClone(def.defaults), ...props };
}

export function defaultSpec() {
  return {
    version: 2,
    page: { widthMM: 180, heightMM: null, margin: 12, background: "none" },
    font: { family: "Helvetica", size: 7 },
    layout: {
      type: "rectangular", direction: "right", branchLengths: "lengths",
      openAngle: 10, rotation: 0, innerRadius: 0, tipSpacing: null, rootEdge: 0, daylight: 3, collapseSlots: 2, cornerRadius: 4,
    },
    branches: {
      color: "#000000", width: 0.6, lineCap: "butt",
      colorMode: "single", colorColumn: null, colorAnnotation: null, discreteStyle: "child",
      lowSupport: { enabled: false, key: "auto", threshold: 0.7, dash: "1.5 1.2" },
    },
    collapsed: {}, // nodeId -> { label }
    scaled: {}, // nodeId -> factor
    scales: {}, // column -> { palette, reverse, min, max, levels, colors }
    legend: { show: true, position: "right", fontSize: null },
    layers: [makeLayer("tipLabels")],
  };
}
