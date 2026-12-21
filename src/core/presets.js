// Example figure presets (used by the app's Examples menu and by scripts/render-examples.mjs).
import { defaultSpec, makeLayer } from "./spec.js";
import { mrcaByNames, tipNames } from "./tree.js";
import { groupsByColumn } from "./treestats.js";

export const EXAMPLES = [
  { id: "timetree", name: "Time tree + heatmap + bars", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
  { id: "fan", name: "Fan with data rings", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
  { id: "asr", name: "Ancestral states (pies)", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
  { id: "beast", name: "BEAST tree with HPD bars", tree: "simulated_beast_mcc.nex", data: null },
  { id: "unrooted", name: "Unrooted (daylight)", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
  { id: "dendro", name: "Dendrogram (top-down)", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
  { id: "collapse", name: "Collapsed clade + dot plot", tree: "simulated_48taxa.tre", data: "simulated_48taxa_traits.csv" },
  { id: "mammals", name: "Mammals: 4,065 species, orders and silhouettes", tree: "mammals_upham2019.tre", data: "mammals_upham2019.csv", large: true },
  { id: "mammalOrders", name: "Mammal orders as triangles sized by species", tree: "mammals_upham2019.tre", data: "mammals_upham2019.csv", large: true },
];

// Living species per order in the Upham et al. (2019) taxonomy, for triangle sizes and labels.
// The tree itself is their DNA-only MCC tree, pruned to the 4,065 living species.
const MAMMAL_SPECIES = {Rodentia:2354,Chiroptera:1282,Eulipotyphla:484,Primates:450,Cetartiodactyla:338,Carnivora:286,Diprotodontia:139,Didelphimorphia:105,Lagomorpha:90,Dasyuromorphia:77,Afrosoricida:55,Cingulata:21,Scandentia:20,Peramelemorphia:19,Macroscelidea:19,Perissodactyla:18,Pilosa:10,Pholidota:8,Paucituberculata:7,Hyracoidea:5,Monotremata:5,Sirenia:4,Dermoptera:2,Proboscidea:2,Notoryctemorphia:2,Microbiotheria:1,Tubulidentata:1};
// PhyloPic searches for orders whose name PhyloPic files differently
const PHYLOPIC_NAME = { Cetartiodactyla: "Artiodactyla", Eulipotyphla: "Erinaceus", Chiroptera: "Chiroptera", Didelphimorphia: "Didelphis", Diprotodontia: "Macropodidae", Dasyuromorphia: "Dasyuridae", Afrosoricida: "Tenrecidae" };
// A muted "natural history" scheme for the mammal examples, ordered so that neighbouring orders on the
// tree get contrasting colours. It is saved in the figure as a colour scheme you can reuse.
const NATURAL_HISTORY = ["#C8963E", "#3D5A80", "#8E4162", "#5B8E7D", "#BC4B51", "#E09F7D", "#6B4E71", "#8CB369", "#4F86A0", "#A44A3F", "#7A8B99", "#D4B483"];
const ORDER_COLOURS = NATURAL_HISTORY;
const SCHEMES = [{ name: "Natural history", colors: NATURAL_HISTORY }];
const comma = (n) => n.toLocaleString("en-US");
const UPHAM_CREDIT = "Tree: Upham, Esselstyn & Jetz (2019) PLOS Biology 17: e3000494. DNA-only MCC tree, pruned to 4,065 living species; from the authors' MamPhy repository (also on VertLife and Dryad).";

export function presetSpec(id, tree, table = null) {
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
    case "mammals": {
      const rowOf = new Map((table?.rows || []).map((r) => [r.species, r]));
      const orders = groupsByColumn(tree, rowOf, "order");
      const big = orders.filter((g) => g.n >= 30 && g.mono);
      s.page.widthMM = 180; s.layout.type = "circular"; s.layout.innerRadius = 0.06;
      s.branches.width = 0.12;
      s.font.size = 7;
      s.palettes = SCHEMES;
      s.scales.superorder = { colors: { Afrotheria: "#D8C7A3", Euarchontoglires: "#9AA7B0", Laurasiatheria: "#C9B6BE", Marsupialia: "#B5C4A8", Monotremata: "#5C5C5C", Xenarthra: "#E6DCC8" } };
      s.layers = [
        ...big.map((g, i) => makeLayer("highlight", { nodeId: g.mrcaId, style: "branches", fill: ORDER_COLOURS[i % ORDER_COLOURS.length], label: g.value, legend: false })),
        makeLayer("heatmap", { columns: ["superorder"], cellWidth: 5, gap: 1.5 }),
        ...big.map((g) => makeLayer("cladeLabel", { nodeId: g.mrcaId, text: `${g.value}`, offset: 4, barWidth: 0.8, fontSize: 6.5 })),
        ...big.slice(0, 10).map((g, i) => makeLayer("silhouette", { anchor: "attached", nodeId: g.mrcaId, place: "label", height: 14, fill: ORDER_COLOURS[i % ORDER_COLOURS.length], search: PHYLOPIC_NAME[g.value] || g.value, autoFetch: true })),
        makeLayer("textBox", { text: UPHAM_CREDIT, x: 12, y: 12, width: 150, fontSize: 5.5, fill: "#F7F7F5", stroke: "#9E9E9E", strokeWidth: 0.4, radius: 2, padding: 4 }),
      ];
      break;
    }
    case "mammalOrders": {
      const rowOf = new Map((table?.rows || []).map((r) => [r.species, r]));
      const orders = groupsByColumn(tree, rowOf, "order").filter((g) => g.n > 1);
      const supers = groupsByColumn(tree, rowOf, "superorder").filter((g) => g.mono && g.n > 3);
      s.page.widthMM = 180;
      s.palettes = SCHEMES;
      s.layout.collapseSize = "species"; s.layout.collapsePerSpecies = 0.012; s.layout.collapseShape = "max";
      s.layout.tipSpacing = 7.5;
      s.branches.width = 0.6;
      // colours go round the scheme in tree order, so neighbouring triangles never share one
      const rank = new Map(T.map((name, i) => [name, i]));
      const firstTip = (g) => Math.min(...T.filter((name) => rowOf.get(name)?.order === g.value).map((name) => rank.get(name)));
      orders.sort((a, b) => firstTip(a) - firstTip(b));
      s.collapsed = Object.fromEntries(orders.map((g, i) => [g.mrcaId, { label: `${g.value} (${comma(MAMMAL_SPECIES[g.value] || g.n)} spp.)`, species: MAMMAL_SPECIES[g.value] || g.n, fill: ORDER_COLOURS[i % ORDER_COLOURS.length] }]));
      s.layers = [
        makeLayer("tipLabels", { fontSize: 6.5, italic: false, labelColumn: "order" }),   // the two one-species orders stay tips
        ...supers.map((g) => makeLayer("cladeLabel", { nodeId: g.mrcaId, text: g.value, offset: 26, barWidth: 1, fontSize: 7 })),
        ...orders.map((g, i) => [g, ORDER_COLOURS[i % ORDER_COLOURS.length]]).filter(([g]) => (MAMMAL_SPECIES[g.value] || 0) >= 70).map(([g, c]) => makeLayer("silhouette", { anchor: "attached", nodeId: g.mrcaId, place: "label", height: 10, fill: c, search: PHYLOPIC_NAME[g.value] || g.value, autoFetch: true })),
        makeLayer("timeAxis", { label: "Time (Ma)", grid: "bands" }),
        makeLayer("geoScale", { levels: ["period", "era"] }),
        makeLayer("textBox", { text: UPHAM_CREDIT, x: 366, y: 652, width: 132, fontSize: 5.5, fill: "#F7F7F5", stroke: "#9E9E9E", strokeWidth: 0.4, radius: 2, padding: 4 }),
      ];
      break;
    }
    default: break;
  }
  return s;
}
