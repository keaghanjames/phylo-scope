// Generates the simulated example trees and trait tables in public/examples/.
// Everything here is simulated (seeded), not real data.
import { writeFileSync, mkdirSync } from "node:fs";
import { toNewick } from "../src/core/io/newick.js";

let seed = 20261221;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const rnorm = () => { let u = 0, v = 0; while (u === 0) u = rnd(); while (v === 0) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

const SYL = ["ar", "be", "ci", "do", "el", "fa", "gu", "hy", "is", "ka", "lo", "mu", "ne", "or", "pa", "qui", "ra", "si", "to", "ul", "ve", "xa", "yo", "zu"];
const GEN = ["Antea", "Borvus", "Cyrrha", "Delmo", "Ephyra", "Fennix", "Galvo", "Hesper", "Ixalus", "Junca"];
const word = (k) => Array.from({ length: k }, () => SYL[Math.floor(rnd() * SYL.length)]).join("");

// Yule tree conditioned on n tips, scaled to root age
function yule(n, rootAge) {
  let lineages = [{ children: [], length: 0 }, { children: [], length: 0 }];
  const root = { children: [...lineages], length: null };
  let t = 0; const events = [];
  while (lineages.length < n) {
    const dt = -Math.log(rnd()) / lineages.length;
    t += dt; lineages.forEach((l) => { l.length += dt; });
    const i = Math.floor(rnd() * lineages.length);
    const parent = lineages[i];
    const a = { children: [], length: 0 }, b = { children: [], length: 0 };
    parent.children = [a, b];
    lineages.splice(i, 1, a, b);
    events.push(t);
  }
  const dt = -Math.log(rnd()) / lineages.length; t += dt; lineages.forEach((l) => { l.length += dt; });
  const k = rootAge / t;
  (function sc(nd) { if (nd.length != null) nd.length = Number((nd.length * k).toFixed(4)); nd.children.forEach(sc); })(root);
  return root;
}

function nameTips(root, cut) {
  // one genus per clade younger than `cut` (fraction of root age), species epithets random
  const h = heights(root); const H = h.get(root);
  const groups = [];
  (function rec(n, parentH) {
    if (h.get(n) < cut * H && parentH >= cut * H) { groups.push(n); return; }
    n.children.forEach((c) => rec(c, h.get(n)));
  })(root, Infinity);
  const used = new Set(); const tips = [];
  groups.forEach((g, gi) => {
    const genus = GEN[gi % GEN.length] + (gi >= GEN.length ? "ia" : "");
    (function rec(n) {
      if (!n.children.length) {
        let nm;
        do { nm = genus + "_" + word(2) + ["us", "a", "is", "ensis", "i"][Math.floor(rnd() * 5)]; } while (used.has(nm));
        used.add(nm); n.name = nm; tips.push(n);
      } else n.children.forEach(rec);
    })(g);
  });
  return tips;
}

function heights(root) {
  const h = new Map();
  (function rec(n) { if (!n.children.length) { h.set(n, 0); return 0; } const v = Math.max(...n.children.map((c) => rec(c) + c.length)); h.set(n, v); return v; })(root);
  return h;
}

function simBM(root, sigma, x0) {
  const v = new Map(); (function rec(n, x) { v.set(n, x); n.children.forEach((c) => rec(c, x + rnorm() * sigma * Math.sqrt(c.length))); })(root, x0); return v;
}
function simMk(root, states, rate, s0) {
  const v = new Map();
  (function rec(n, s) {
    v.set(n, s);
    n.children.forEach((c) => {
      let cur = s; let t = 0;
      while (true) { t += -Math.log(rnd()) / rate; if (t > c.length) break; const others = states.filter((x) => x !== cur); cur = others[Math.floor(rnd() * others.length)]; }
      rec(c, cur);
    });
  })(root, s0);
  return v;
}

mkdirSync("public/examples", { recursive: true });

// ---------- Example 1: 48-tip time tree + trait table ----------
{
  const tree = yule(48, 62);
  const tips = nameTips(tree, 0.65);
  const habitat = simMk(tree, ["Forest", "Grassland", "Desert"], 0.012, "Forest");
  const mass = simBM(tree, 0.18, Math.log(150));
  const temp = simBM(tree, 0.6, 18);
  const rain = simBM(tree, 60, 900);
  const lit = simBM(tree, 0.15, 1.5);
  const sem = simMk(tree, ["Iteroparous", "Semelparous"], 0.01, "Iteroparous");
  // support values
  (function rec(n) { if (n.children.length) { n.name = String(Math.min(100, Math.round(60 + 45 * rnd()))); n.children.forEach(rec); } })(tree);
  tree.name = "";
  writeFileSync("public/examples/simulated_48taxa.tre", toNewick(tree) + "\n");
  const rows = ["species,habitat,reproduction,body_mass_g,mean_temp_C,annual_rain_mm,litter_size"];
  tips.forEach((t, i) => {
    const miss = i === 7 ? "NA" : null;
    rows.push([t.name, habitat.get(t), sem.get(t), Math.exp(mass.get(t)).toFixed(1), temp.get(t).toFixed(1), miss ?? Math.max(50, rain.get(t)).toFixed(0), Math.max(1, Math.exp(lit.get(t))).toFixed(1)].join(","));
  });
  writeFileSync("public/examples/simulated_48taxa_traits.csv", rows.join("\n") + "\n");
}

// ---------- Example 2: BEAST-style annotated NEXUS ----------
{
  const tree = yule(24, 95);
  const tips = nameTips(tree, 0.5);
  const h = heights(tree);
  const ann = [];
  (function rec(n) {
    if (n.children.length) {
      const H = h.get(n);
      const lo = H * (0.82 + 0.08 * rnd()), hi = H * (1.12 + 0.12 * rnd());
      n.annotations = { posterior: Number((0.55 + 0.45 * rnd()).toFixed(3)), height: Number(H.toFixed(3)), "height_95%_HPD": [Number(lo.toFixed(3)), Number(hi.toFixed(3))] };
      ann.push(n);
      n.children.forEach(rec);
    }
  })(tree);
  // translate table
  const map = tips.map((t, i) => [String(i + 1), t.name]);
  tips.forEach((t, i) => { t.name = String(i + 1); });
  const nwk = toNewick(tree);
  const nex = `#NEXUS\n\nBegin taxa;\n\tDimensions ntax=${tips.length};\n\tTaxlabels\n${map.map((m) => "\t\t" + m[1]).join("\n")}\n\t\t;\nEnd;\n\nBegin trees;\n\tTranslate\n${map.map((m, i) => `\t\t${m[0]} ${m[1]}${i < map.length - 1 ? "," : ""}`).join("\n")}\n;\ntree TREE1 = [&R] ${nwk}\nEnd;\n`;
  writeFileSync("public/examples/simulated_beast_mcc.nex", nex);
}
console.log("examples written");
