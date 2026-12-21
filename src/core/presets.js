// Example figure presets (used by the app's Examples menu and by scripts/render-examples.mjs).
import { defaultSpec, makeLayer } from "./spec.js";
import { mrcaByNames, tipNames } from "./tree.js";

export const EXAMPLES = [
  { id: "timetree", name: "Time tree + heatmap + bars", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
  { id: "fan", name: "Fan with data rings", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
  { id: "asr", name: "Ancestral states (pies)", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
  { id: "beast", name: "BEAST tree with HPD bars", tree: "simulated_beast_mcc.nex", data: null },
  { id: "unrooted", name: "Unrooted (daylight)", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
  { id: "dendro", name: "Dendrogram (top-down)", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
  { id: "collapse", name: "Collapsed clade + dot plot", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
];

export function presetSpec(id, tree) {
  const T = tipNames(tree);
  const genus = (g) => mrcaByNames(tree, T.filter((x) => x.startsWith(g + "_")));
  const s = defaultSpec();
  switch (id) {
    case "timetree":
      s.layers = [
        makeLayer("highlight", { nodeId: genus("Antea"), fill: "#56B4E9", label: "Antea" }),
        makeLayer("supportSymbols"),
        makeLayer("tipLabels"),
        makeLayer("heatmap", { columns: ["habitat", "reproduction"], cellWidth: 9 }),
        makeLayer("bars", { column: "body_mass_g", width: 60, fill: "#555555" }),
        makeLayer("cladeLabel", { nodeId: genus("Hesper"), text: "Hesper" }),
        makeLayer("cladeLabel", { nodeId: genus("Antea"), text: "Antea" }),
        makeLayer("cladeLabel", { nodeId: genus("Cyrrha"), text: "Cyrrha" }),
        makeLayer("cladeLabel", { nodeId: genus("Borvus"), text: "Borvus" }),
        makeLayer("timeAxis", { label: "Time (Ma)", grid: "bands" }),
        makeLayer("geoScale", { levels: ["epoch", "period"] }),
      ];
      break;
    case "fan":
      s.layout.type = "fan"; s.layout.openAngle = 20;
      s.branches.colorMode = "asr"; s.branches.colorColumn = "body_mass_g"; s.branches.width = 1;
      s.scales.body_mass_g = { log: true, palette: "plasma" };
      s.layers = [
        makeLayer("tipLabels", { fontSize: 5.5 }),
        makeLayer("heatmap", { columns: ["habitat", "reproduction", "mean_temp_C"], cellWidth: 7, gap: 0.8 }),
        makeLayer("cladeLabel", { nodeId: genus("Antea"), text: "Antea", rotate: true }),
        makeLayer("timeAxis", { label: "", grid: "dashed" }),
      ];
      break;
    case "asr":
      s.page.widthMM = 120;
      s.branches.colorMode = "asr"; s.branches.colorColumn = "habitat"; s.branches.width = 0.9;
      s.layers = [makeLayer("pies", { column: "habitat", radius: 3.2 }), makeLayer("tipPoints", { colorBy: "habitat", size: 3.4 }), makeLayer("tipLabels", { offset: 4 }), makeLayer("scaleBar", { label: "10 Myr", length: 10 })];
      break;
    case "beast":
      s.page.widthMM = 140;
      s.branches.lowSupport.enabled = true; s.branches.lowSupport.threshold = 0.9;
      s.layers = [makeLayer("hpd"), makeLayer("nodeLabels", { source: "annotation", annotationKey: "posterior", decimals: 2 }), makeLayer("tipLabels"), makeLayer("timeAxis", { grid: "lines" }), makeLayer("geoScale", { levels: ["epoch"] })];
      break;
    case "unrooted":
      s.page.widthMM = 120; s.layout.type = "daylight";
      s.layers = [makeLayer("tipLabels", { fontSize: 5 }), makeLayer("tipPoints", { colorBy: "habitat", size: 2.5 }), makeLayer("scaleBar", {})];
      break;
    case "dendro":
      s.layout.type = "roundrect"; s.layout.direction = "down"; s.layout.branchLengths = "cladogram";
      s.layers = [makeLayer("tipLabels", { fontSize: 5.5 }), makeLayer("heatmap", { columns: ["habitat"], cellWidth: 6 }), makeLayer("cladeLabel", { nodeId: genus("Borvus"), text: "Borvus" })];
      break;
    case "collapse":
      s.page.widthMM = 120; s.layout.direction = "left"; s.layout.type = "slanted";
      s.collapsed = { [genus("Antea")]: { label: "Antea (8 spp.)" } };
      s.layers = [makeLayer("tipLabels", { align: true }), makeLayer("dots", { column: "litter_size", width: 40, stem: true }), makeLayer("highlight", { nodeId: genus("Cyrrha"), style: "branches", fill: "#D55E00", label: "Cyrrha", legend: true })];
      break;
    default: break;
  }
  return s;
}
