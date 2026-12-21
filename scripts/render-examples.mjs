// Renders example figures to SVG and PDF (via jsdom + svg2pdf.js, the same path the app uses)
// into ./out-examples, for checking exports outside the browser.
// Usage: node scripts/render-examples.mjs [name-filter]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { parseTreeText } from "../src/core/io/nexus.js";
import { parseDelimited } from "../src/core/io/table.js";
import { assignIds, ladderize, mrcaByNames } from "../src/core/tree.js";
import { renderFigure } from "../src/core/render.js";
import { sceneToSVG } from "../src/core/svg.js";
import { defaultSpec, makeLayer } from "../src/core/spec.js";

const filter = process.argv[2] || "";
mkdirSync("out-examples", { recursive: true });

const t48 = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/simulated_48taxa.tre", "utf8"))[0].tree)));
const traits = parseDelimited(readFileSync("public/examples/simulated_48taxa_traits.csv", "utf8"));
const beast = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/simulated_beast_mcc.nex", "utf8"))[0].tree)));

const tips = (t) => { const o = []; (function r(n) { if (!n.children.length) o.push(n.name); else n.children.forEach(r); })(t); return o; };
const T = tips(t48);
const clade = (a, b) => mrcaByNames(t48, [a, b]);
const genus = (g) => mrcaByNames(t48, T.filter((x) => x.startsWith(g + "_")));
console.log([...new Set(T.map((x) => x.split("_")[0]))].map((g) => g + ":" + T.filter((x) => x.startsWith(g + "_")).length).join(" "));

const figs = {
  "01-rect-heatmap": () => {
    const s = defaultSpec();
    s.page.widthMM = 180;
    s.layers = [
      makeLayer("highlight", { nodeId: genus("Antea"), fill: "#56B4E9", label: "Antea", legend: false }),
      makeLayer("supportSymbols"),
      makeLayer("tipLabels"),
      makeLayer("heatmap", { columns: ["habitat", "reproduction"], cellWidth: 9 }),
      makeLayer("bars", { column: "body_mass_g", width: 60, fill: "#555555" }),
      makeLayer("cladeLabel", { nodeId: genus("Antea"), text: "Antea" }),
      makeLayer("cladeLabel", { nodeId: genus("Borvus"), text: "Borvus" }),
      makeLayer("cladeLabel", { nodeId: genus("Hesper"), text: "Hesper" }),
      makeLayer("cladeLabel", { nodeId: genus("Cyrrha"), text: "Cyrrha" }),
      makeLayer("timeAxis", { label: "Time (Ma)", grid: "bands" }),
      makeLayer("geoScale", { levels: ["epoch", "period"] }),
    ];
    return { tree: t48, table: traits, spec: s };
  },
  "02-circular-rings": () => {
    const s = defaultSpec();
    s.page.widthMM = 180;
    s.layout.type = "fan"; s.layout.openAngle = 20; s.layout.rotation = 0;
    s.branches.colorMode = "asr"; s.branches.colorColumn = "body_mass_g"; s.branches.width = 1; s.scales.body_mass_g = { log: true, palette: "plasma" };
    s.layers = [
      makeLayer("tipLabels", { fontSize: 5.5 }),
      makeLayer("heatmap", { columns: ["habitat", "reproduction", "mean_temp_C"], cellWidth: 7, gap: 0.8 }),
      makeLayer("cladeLabel", { nodeId: genus("Antea"), text: "Antea", rotate: true }),
      makeLayer("timeAxis", { label: "", grid: "dashed" }),
    ];
    return { tree: t48, table: traits, spec: s };
  },
  "03-asr-pies": () => {
    const s = defaultSpec();
    s.page.widthMM = 120;
    s.branches.colorMode = "asr"; s.branches.colorColumn = "habitat"; s.branches.width = 0.9;
    s.layers = [makeLayer("pies", { column: "habitat", radius: 3.2 }), makeLayer("tipPoints", { colorBy: "habitat", size: 3.4 }), makeLayer("tipLabels", { offset: 4 }), makeLayer("scaleBar", { label: "10 Myr", length: 10 })];
    return { tree: t48, table: traits, spec: s };
  },
  "04-beast-hpd": () => {
    const s = defaultSpec();
    s.page.widthMM = 140; s.layout.type = "rectangular";
    s.branches.lowSupport.enabled = true; s.branches.lowSupport.threshold = 0.9;
    s.layers = [makeLayer("hpd"), makeLayer("nodeLabels", { source: "annotation", annotationKey: "posterior", decimals: 2 }), makeLayer("tipLabels"), makeLayer("timeAxis", { grid: "lines" }), makeLayer("geoScale", { levels: ["epoch"] })];
    return { tree: beast, table: null, spec: s };
  },
  "05-unrooted": () => {
    const s = defaultSpec();
    s.page.widthMM = 120; s.layout.type = "daylight";
    s.layers = [makeLayer("tipLabels", { fontSize: 5 }), makeLayer("tipPoints", { colorBy: "habitat", size: 2.5 }), makeLayer("scaleBar", {})];
    return { tree: t48, table: traits, spec: s };
  },
  "06-dendrogram-down": () => {
    const s = defaultSpec();
    s.page.widthMM = 180; s.layout.type = "roundrect"; s.layout.direction = "down"; s.layout.branchLengths = "cladogram";
    s.layers = [makeLayer("tipLabels", { fontSize: 5.5 }), makeLayer("heatmap", { columns: ["habitat"], cellWidth: 6 }), makeLayer("cladeLabel", { nodeId: genus("Borvus"), text: "Borvus" })];
    return { tree: t48, table: traits, spec: s };
  },
  "07-left-aligned-dots": () => {
    const s = defaultSpec();
    s.page.widthMM = 120; s.layout.direction = "left"; s.layout.type = "slanted";
    s.collapsed = { [genus("Antea")]: { label: "Antea (8 spp.)" } };
    s.layers = [makeLayer("tipLabels", { align: true }), makeLayer("dots", { column: "litter_size", width: 40, stem: true }), makeLayer("highlight", { nodeId: genus("Cyrrha"), style: "branches", fill: "#D55E00", label: "Cyrrha", legend: true })];
    return { tree: t48, table: traits, spec: s };
  },
};

import { sceneToPDF } from "../src/core/pdf.js";

for (const [name, make] of Object.entries(figs)) {
  if (filter && !name.includes(filter)) continue;
  const { tree, table, spec } = make();
  let fig;
  try { fig = renderFigure({ tree, table, spec }); } catch (e) { console.log("RENDER FAIL", name, e.message, e.stack.split("\n").slice(1, 4).join(" | ")); continue; }
  const svg = sceneToSVG(fig, { title: name });
  writeFileSync(`out-examples/${name}.svg`, svg);
  const pdf = sceneToPDF(fig);
  writeFileSync(`out-examples/${name}.pdf`, Buffer.from(pdf.output("arraybuffer")));
  console.log(name, Math.round(fig.width), "x", Math.round(fig.height), "pt", fig.stats);
}
