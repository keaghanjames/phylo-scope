// Core tests: parsers, tree edits, ancestral states, and the SVG/PDF export contract.
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseNewick, toNewick } from "../src/core/io/newick.js";
import { parseTreeText, parseNexus } from "../src/core/io/nexus.js";
import { parseDelimited } from "../src/core/io/table.js";
import { assignIds, ladderize, reroot, midpointRoot, rotate, dropTips, tipNames, isTip, walk, mrcaByNames, supportOf } from "../src/core/tree.js";
import { discreteASR, continuousASR } from "../src/core/asr.js";
import { renderFigure } from "../src/core/render.js";
import { sceneToSVG } from "../src/core/svg.js";
import { sceneToPDF } from "../src/core/pdf.js";
import { EXAMPLES, presetSpec } from "../src/core/presets.js";
import { defaultSpec, makeLayer, LAYER_TYPES, renameColumn } from "../src/core/spec.js";

const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} ≈ ${b}`);
const sumLen = (t) => { let s = 0; walk(t, (n, p) => { if (p) s += n.length || 0; }); return s; };

test("newick: quoted labels, comments, support, BEAST and NHX annotations", () => {
  const t = parseNewick("(('Homo sapiens':1.5[&rate=0.2,height_95%_HPD={1.1,2.3}],B_b:2)95:0.5[&&NHX:S=x:B=80],[comment]C:3);");
  assert.deepEqual(tipNames(t), ["Homo sapiens", "B_b", "C"]);
  const homo = t.children[0].children[0];
  assert.equal(homo.length, 1.5);
  assert.equal(homo.annotations.rate, 0.2);
  assert.deepEqual(homo.annotations["height_95%_HPD"], [1.1, 2.3]);
  assert.equal(t.children[0].name, "95");
  assert.equal(t.children[0].annotations.B, 80);
  // round trip
  const again = parseNewick(toNewick(t));
  assert.deepEqual(tipNames(again), tipNames(t));
  assert.deepEqual(again.children[0].children[0].annotations["height_95%_HPD"], [1.1, 2.3]);
});

test("nexus: translate table, multiple trees, [&R]", () => {
  const nex = `#NEXUS\nbegin trees;\n translate 1 'Mus musculus', 2 Rattus_norvegicus, 3 Homo;\n tree one = [&R] ((1:1,2:1)[&posterior=0.99]:1,3:2);\n tree two = ((1,3),2);\nend;`;
  const trees = parseNexus(nex);
  assert.equal(trees.length, 2);
  assert.deepEqual(tipNames(trees[0].tree), ["Mus musculus", "Rattus_norvegicus", "Homo"]);
  assert.equal(trees[0].tree.children[0].annotations.posterior, 0.99);
  assert.deepEqual(tipNames(trees[1].tree), ["Mus musculus", "Homo", "Rattus_norvegicus"]);
  const ex = parseTreeText(readFileSync("public/examples/simulated_beast_mcc.nex", "utf8"));
  assert.equal(tipNames(ex[0].tree).length, 24);
});

test("table: delimiter, NA handling, type detection", () => {
  const t = parseDelimited("sp\tmass\tstate\tbin\nA\t1.5\tx\t0\nB\tNA\ty\t1\nC\t3\t\t1\n");
  assert.equal(t.key, "sp");
  assert.deepEqual(t.columns.map((c) => c.type), ["key", "continuous", "discrete", "discrete"]);
  assert.equal(t.rows[1].mass, null);
  assert.equal(t.rows[2].state, null);
  assert.equal(t.rows[0].mass, 1.5);
});

test("tree edits keep tips and total length", () => {
  const t = assignIds(parseNewick("((A:1,B:2):1,(C:1,(D:1,E:3):2):0.5);"));
  const L = sumLen(t);
  const id = mrcaByNames(t, ["D", "E"]);
  const r = assignIds(reroot(t, id, 0.5));
  assert.deepEqual([...tipNames(r)].sort(), ["A", "B", "C", "D", "E"]);
  close(sumLen(r), L);
  assert.equal(r.children.length, 2);
  const m = midpointRoot(t);
  close(sumLen(m), L);
  // midpoint: the two longest root-to-tip paths are equal
  const depths = []; (function rec(n, d) { if (isTip(n)) depths.push(d); else n.children.forEach((c) => rec(c, d + (c.length || 0))); })(m, 0);
  const longest = 3 + 2 + 0.5 + 1 + 2; // E to B
  close(Math.max(...depths), longest / 2);
  const rot = rotate(t, t.id);
  assert.equal(tipNames(rot)[0], "C");
  const d = dropTips(t, ["A"]);
  assert.deepEqual(tipNames(d), ["B", "C", "D", "E"]);
  assert.equal(d.children[0].name, "B");
  assert.equal(d.children[0].length, 3);
  const lad = ladderize(t);
  assert.ok(tipNames(lad).length === 5);
});

test("support values from labels or annotations", () => {
  const t = parseNewick("((A,B)87,(C,D)[&posterior=0.93]);");
  assert.equal(supportOf(t.children[0]), 87);
  assert.equal(supportOf(t.children[1]), 0.93);
  assert.equal(supportOf(t.children[1], "posterior"), 0.93);
});

test("continuous ASR equals the ML (GLS) solution under Brownian motion", () => {
  const t = assignIds(parseNewick("((A:1,B:2):1,(C:0.5,(D:1,E:1.5):0.7):1.2);"));
  const x = new Map([["A", 1], ["B", 3], ["C", -1], ["D", 2], ["E", 0.5]]);
  const res = continuousASR(t, x);
  // brute force: minimise sum (x_child - x_parent)^2 / t over internal values (linear system)
  const internal = []; walk(t, (n) => { if (!isTip(n)) internal.push(n); });
  const idx = new Map(internal.map((n, i) => [n.id, i]));
  const k = internal.length;
  const A = Array.from({ length: k }, () => new Array(k).fill(0)); const b = new Array(k).fill(0);
  walk(t, (n, p) => {
    if (!p) return;
    const w = 1 / n.length; const i = idx.get(p.id);
    A[i][i] += w;
    if (isTip(n)) b[i] += w * x.get(n.name);
    else { const j = idx.get(n.id); A[j][j] += w; A[i][j] -= w; A[j][i] -= w; }
  });
  // gaussian elimination
  for (let c = 0; c < k; c++) {
    for (let r = c + 1; r < k; r++) { const f = A[r][c] / A[c][c]; for (let q = c; q < k; q++) A[r][q] -= f * A[c][q]; b[r] -= f * b[c]; }
  }
  const sol = new Array(k).fill(0);
  for (let r = k - 1; r >= 0; r--) { let s = b[r]; for (let q = r + 1; q < k; q++) s -= A[r][q] * sol[q]; sol[r] = s / A[r][r]; }
  internal.forEach((n, i) => close(res.values.get(n.id), sol[i], 1e-9));
});

test("discrete ASR marginals equal brute-force enumeration (Mk, equal rates)", () => {
  const t = assignIds(parseNewick("((A:0.3,B:0.8):0.5,(C:0.4,D:0.2):0.6);"));
  const st = new Map([["A", "x"], ["B", "y"], ["C", "y"], ["D", "y"]]);
  const res = discreteASR(t, st, { rate: 0.7 });
  const K = 2, q = 0.7, S = ["x", "y"];
  const P = (tt, a, b) => { const e = Math.exp(-K * q * tt); return a === b ? 1 / K + (K - 1) / K * e : 1 / K - e / K; };
  const internal = []; walk(t, (n) => { if (!isTip(n)) internal.push(n); });
  const marg = new Map(internal.map((n) => [n.id, [0, 0]]));
  for (let mask = 0; mask < 1 << internal.length; mask++) {
    const s = new Map(internal.map((n, i) => [n.id, (mask >> i) & 1]));
    let p = 1 / K;
    walk(t, (n, par) => {
      if (!par) return;
      const a = s.get(par.id); const b = isTip(n) ? S.indexOf(st.get(n.name)) : s.get(n.id);
      p *= P(n.length, a, b);
    });
    internal.forEach((n) => { marg.get(n.id)[s.get(n.id)] += p; });
  }
  internal.forEach((n) => {
    const m = marg.get(n.id); const tot = m[0] + m[1];
    close(res.probs.get(n.id)[0], m[0] / tot, 1e-9);
  });
  // ML rate search returns a finite positive rate
  const fit = discreteASR(t, st);
  assert.ok(fit.rate > 0 && isFinite(fit.logLik));
});

function exampleFigures() {
  return EXAMPLES.map((ex) => {
    const tree = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/" + ex.tree, "utf8"))[0].tree)));
    const table = ex.data ? parseDelimited(readFileSync("public/examples/" + ex.data, "utf8")) : null;
    return { ex, fig: renderFigure({ tree, table, spec: presetSpec(ex.id, tree, table) }), tree, table };
  });
}

test("SVG export contract: points, named unique groups, live text, no rasters/clips/filters", () => {
  for (const { ex, fig } of exampleFigures()) {
    const svg = sceneToSVG(fig);
    assert.match(svg, /<svg [^>]*width="[\d.]+pt" height="[\d.]+pt" viewBox="0 0 [\d.]+ [\d.]+"/, ex.id);
    assert.ok(!/<image|<clipPath|<filter|<mask|<foreignObject|class=|<style/.test(svg), ex.id + " has no rasters, clips, filters or CSS");
    const ids = [...svg.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, ex.id + " ids unique");
    assert.ok(ids.includes("tree-branches"), ex.id + " has a branches group");
    const texts = [...svg.matchAll(/<text [^>]*font-family="([^"]+)"[^>]*>([^<]*)<\/text>/g)];
    assert.ok(texts.length > 10, ex.id + " has live text");
    assert.ok(texts.every((m) => /Helvetica|Times|Courier/.test(m[1])), ex.id + " uses standard fonts");
    assert.ok(!svg.includes("NaN") && !svg.includes("undefined") && !svg.includes("Infinity"), ex.id + " has no NaN/undefined");
  }
});

test("PDF export contract: vector, standard fonts, text is text", () => {
  for (const { ex, fig } of exampleFigures()) {
    const raw = sceneToPDF(fig).output();
    assert.ok(/\/BaseFont \/Helvetica/.test(raw), ex.id + " uses Helvetica");
    assert.ok(!/\/Subtype \/Image/.test(raw), ex.id + " has no images");
    const m = raw.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
    close(Number(m[1]), fig.width, 1e-2); close(Number(m[2]), fig.height, 1e-2);
  }
});

test("every layer type renders in every layout", () => {
  const tree = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/simulated_48taxa.tre", "utf8"))[0].tree)));
  const table = parseDelimited(readFileSync("public/examples/simulated_48taxa_traits.csv", "utf8"));
  const T = tipNames(tree);
  const clade = mrcaByNames(tree, T.slice(0, 5));
  for (const type of ["rectangular", "slanted", "roundrect", "curved", "ellipse", "circular", "fan", "unrooted", "daylight"]) {
    for (const dir of ["right", "left", "down", "up"]) {
      if (dir !== "right" && /circular|fan|unrooted|daylight/.test(type)) continue;
      const s = defaultSpec();
      s.layout.type = type; s.layout.direction = dir;
      s.branches.colorMode = "asr"; s.branches.colorColumn = "body_mass_g";
      s.layers = Object.keys(LAYER_TYPES).map((k) => makeLayer(k, {
        nodeId: clade, column: k === "pies" ? "habitat" : "body_mass_g", columns: ["habitat", "mean_temp_C"],
        links: [{ from: T[0], to: T[10] }], colorBy: k === "tipPoints" ? "habitat" : null,
      }));
      s.collapsed = { [mrcaByNames(tree, T.slice(30, 33))]: { label: "x" } };
      const fig = renderFigure({ tree, table, spec: s });
      const svg = sceneToSVG(fig);
      assert.ok(!svg.includes("NaN") && !svg.includes("undefined"), `${type}/${dir} renders cleanly`);
      assert.ok(fig.width > 0 && fig.height > 0);
    }
  }
});

test("renaming a data column updates the table, layers, branch colouring and scales", () => {
  const tree = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/simulated_48taxa.tre", "utf8"))[0].tree)));
  const table = parseDelimited(readFileSync("public/examples/simulated_48taxa_traits.csv", "utf8"));
  const spec = presetSpec("fan", tree);
  spec.layers.push(makeLayer("tipPoints", { colorBy: "habitat" }));
  let doc = { tree, table, spec };
  doc = renameColumn(doc, "body_mass_g", "Body mass (g)");
  doc = renameColumn(doc, "habitat", "Habitat");
  assert.ok(doc.table.columns.some((c) => c.name === "Body mass (g)"));
  assert.ok(!doc.table.columns.some((c) => c.name === "body_mass_g"));
  assert.ok(doc.table.rows.every((r) => "Body mass (g)" in r && !("body_mass_g" in r)));
  assert.equal(doc.spec.branches.colorColumn, "Body mass (g)");
  assert.equal(doc.spec.scales["Body mass (g)"].log, true);
  assert.ok(doc.spec.layers.find((l) => l.type === "heatmap").columns.includes("Habitat"));
  assert.equal(doc.spec.layers.find((l) => l.type === "tipPoints").colorBy, "Habitat");
  assert.equal(table.columns[1].name, "habitat", "original table untouched");
  assert.throws(() => renameColumn(doc, "Habitat", "reproduction"), /already a column/);
  const svg = sceneToSVG(renderFigure(doc));
  assert.ok(svg.includes(">Body mass (g)<") && svg.includes(">Habitat<"), "legends use the new names");
});

test("category labels change the legend and label text but not the data", () => {
  const tree = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/simulated_48taxa.tre", "utf8"))[0].tree)));
  const table = parseDelimited(readFileSync("public/examples/simulated_48taxa_traits.csv", "utf8"));
  const spec = presetSpec("asr", tree);
  spec.scales.habitat = { labels: { Forest: "Closed forest", Desert: "Arid" } };
  spec.layers.push(makeLayer("heatmap", { columns: ["habitat"] }));
  const before = JSON.stringify(table);
  const fig = renderFigure({ tree, table, spec });
  const svg = sceneToSVG(fig);
  assert.ok(svg.includes(">Closed forest<") && svg.includes(">Arid<") && svg.includes(">Grassland<"), "legend shows the new labels");
  assert.ok(!/>Forest</.test(svg) && !/>Desert</.test(svg), "old labels gone from the figure");
  assert.equal(JSON.stringify(table), before, "data unchanged");
  // same label + same colour share one legend entry
  spec.scales.habitat = { labels: { Forest: "Wooded", Grassland: "Wooded" }, colors: { Forest: "#009E73", Grassland: "#009E73" } };
  const svg2 = sceneToSVG(renderFigure({ tree, table, spec }));
  assert.equal((svg2.match(/>Wooded</g) || []).length, 1, "merged legend entry");
  // label text from a column uses the display labels
  const s3 = defaultSpec(); s3.layers = [makeLayer("tipLabels", { labelColumn: "habitat" })]; s3.scales.habitat = { labels: { Desert: "Arid" } };
  assert.ok(sceneToSVG(renderFigure({ tree, table, spec: s3 })).includes(">Arid<"));
});

test("silhouette SVGs are sanitised and keep their transforms", async () => {
  const { parseSilhouetteSVG } = await import("../src/core/silhouette.js");
  const s = parseSilhouetteSVG(readFileSync("test/fixtures/test-silhouette.svg", "utf8"));
  assert.deepEqual(s.viewBox, [0, 0, 1536, 1024]);
  const flat = JSON.stringify(s.shapes);
  assert.ok(!/script|alert|onclick|style|image|example\.com/i.test(flat), "scripts, handlers, styles and images are dropped");
  assert.equal(s.shapes[0].t, "g");
  assert.equal(s.shapes[0].a.transform, "translate(0,1024) scale(0.1,-0.1)");
  assert.equal(s.count, 2, "path + white eye; the fill=none rect is dropped");
  assert.ok(flat.includes('"data-white":"1"'));
  assert.throws(() => parseSilhouetteSVG("<html></html>"), /isn't an SVG/);
  assert.throws(() => parseSilhouetteSVG('<svg viewBox="0 0 10 10"><text>hi</text></svg>'), /No filled shapes/);
});

test("licences and credits", async () => {
  const { describeLicense, silhouetteCredits } = await import("../src/core/silhouette.js");
  assert.equal(describeLicense("https://creativecommons.org/publicdomain/zero/1.0/").needsCredit, false);
  const nc = describeLicense("https://creativecommons.org/licenses/by-nc-sa/3.0/");
  assert.equal(nc.short, "CC BY-NC-SA 3.0"); assert.ok(nc.nonCommercial && nc.shareAlike);
  assert.equal(describeLicense("https://creativecommons.org/licenses/by/4.0/").short, "CC BY 4.0");
  const vb = [0, 0, 10, 10], shapes = [{ t: "path", a: { d: "M0,0H10V10Z" }, c: null }];
  const layers = [
    { type: "silhouette", image: { uuid: "a", name: "Antechinus", attribution: "A. Person", license: "https://creativecommons.org/licenses/by/3.0/", source: "phylopic", viewBox: vb, shapes } },
    { type: "silhouette", image: { uuid: "a", name: "Antechinus", attribution: "A. Person", license: "https://creativecommons.org/licenses/by/3.0/", source: "phylopic", viewBox: vb, shapes } },
    { type: "silhouette", image: { uuid: "b", name: "Sminthopsis", attribution: "B. Person", license: "https://creativecommons.org/licenses/by-nc/3.0/", source: "phylopic", viewBox: vb, shapes } },
  ];
  const c = silhouetteCredits(layers);
  assert.equal(c.items.length, 2, "same image credited once");
  assert.match(c.sentence, /Antechinus, A\. Person \(CC BY 3\.0\); Sminthopsis, B\. Person \(CC BY-NC 3\.0\)/);
  assert.equal(c.nonCommercial.length, 1);
});

test("silhouettes render as vector groups, free or attached, and survive PDF export", async () => {
  const { parseSilhouetteSVG } = await import("../src/core/silhouette.js");
  const image = { ...parseSilhouetteSVG(readFileSync("test/fixtures/test-silhouette.svg", "utf8")), name: "Test beast", source: "upload" };
  const tree = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/simulated_48taxa.tre", "utf8"))[0].tree)));
  const T = tipNames(tree);
  for (const type of ["rectangular", "fan", "daylight"]) {
    const s = defaultSpec(); s.layout.type = type;
    s.layers = [makeLayer("tipLabels"),
      makeLayer("silhouette", { image, anchor: "free", x: 60, y: 40, height: 30, fill: "#D55E00", stroke: "#000000", strokeWidth: 0.5, rotate: 20, flipX: true }),
      makeLayer("silhouette", { image, anchor: "attached", nodeId: mrcaByNames(tree, T.filter((x) => x.startsWith("Antea_"))), place: "aligned", height: 20 }),
      makeLayer("silhouette", { image, anchor: "attached", nodeId: tree.children[0].children[0].id, place: "node", height: 10 }),
      makeLayer("silhouette", { image, anchor: "attached", nodeId: [...(function* g(n) { if (!n.children.length) yield n; else for (const c of n.children) yield* g(c); })(tree)][3].id, place: "label", height: 8 })];
    const fig = renderFigure({ tree, table: null, spec: s });
    const svg = sceneToSVG(fig);
    assert.equal((svg.match(/<g id="silhouette-Test-beast/g) || []).length, 4, type + ": four silhouette groups");
    assert.ok(/fill="#d55e00"/i.test(svg) && svg.includes('fill="#FFFFFF"'), type + ": fill colour and white details");
    assert.ok(!/<image|script/.test(svg) && !svg.includes("NaN"), type + ": vector only, no NaN");
    assert.equal(fig.silhouettes.length, 4);
    const free = fig.silhouettes[0]; close(free.cx, 60); close(free.cy, 40);
    const raw = sceneToPDF(fig).output();
    assert.ok(!/\/Subtype \/Image/.test(raw), type + ": PDF has no images");
  }
});

test("R code export: a ggtree script for every example and every layer, which parses in R where R is installed", async () => {
  const { figureToR } = await import("../src/core/rcode.js");
  const { spawnSync } = await import("node:child_process");
  const { writeFileSync, mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const hasR = spawnSync("Rscript", ["--version"]).status === 0;
  const dir = mkdtempSync(tmpdir() + "/rcode-");
  const scripts = [];
  for (const ex of EXAMPLES) {
    const tree = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/" + ex.tree, "utf8"))[0].tree)));
    const table = ex.data ? parseDelimited(readFileSync("public/examples/" + ex.data, "utf8")) : null;
    const spec = presetSpec(ex.id, tree, table);
    const fig = renderFigure({ tree, table, spec });
    const r = figureToR({ tree, table, spec, fig, name: ex.id });
    assert.ok(/p <- ggtree\(tree/.test(r), ex.id + " draws with ggtree");
    assert.ok(!/NaN|undefined|\[object/.test(r), ex.id + " has no NaN/undefined");
    scripts.push([ex.id, r]);
  }
  const byId = Object.fromEntries(scripts);
  assert.match(byId.timetree, /geom_tile\(data = trk/); assert.doesNotMatch(byId.timetree, /geom_fruit/); assert.match(byId.timetree, /geom_rect\(data = geo/); assert.doesNotMatch(byId.timetree, /revts\(/); assert.match(byId.timetree, /# clade label: Antea/);
  assert.match(byId.fan, /layout = "fan"/); assert.match(byId.fan, /fastAnc\(/);
  assert.match(byId.asr, /fitMk\(/); assert.match(byId.asr, /nodepie\(/);
  assert.match(byId.beast, /read\.beast\(/); assert.match(byId.beast, /geom_range\(/);
  // every layer type in every layout
  const tree = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/simulated_48taxa.tre", "utf8"))[0].tree)));
  const table = parseDelimited(readFileSync("public/examples/simulated_48taxa_traits.csv", "utf8"));
  const T = tipNames(tree);
  const clade = mrcaByNames(tree, T.slice(0, 5));
  for (const type of ["rectangular", "curved", "fan", "daylight"]) {
    const s = defaultSpec();
    s.layout.type = type;
    s.layers = Object.keys(LAYER_TYPES).filter((k) => k !== "silhouette").map((k) => makeLayer(k, {
      nodeId: clade, column: k === "pies" ? "habitat" : "body_mass_g", columns: ["habitat", "mean_temp_C"],
      links: [{ from: T[0], to: T[10] }], colorBy: k === "tipPoints" ? "habitat" : null,
    }));
    const fig = renderFigure({ tree, table, spec: s });
    const r = figureToR({ tree, table, spec: s, fig, name: "all-" + type });
    assert.ok(!/NaN|undefined|\[object/.test(r), type + " script is clean");
    scripts.push(["all-" + type, r]);
  }
  if (hasR) {
    for (const [id, r] of scripts) {
      const f = `${dir}/${id}.R`; writeFileSync(f, r);
      const res = spawnSync("Rscript", ["-e", `invisible(parse("${f}"))`], { encoding: "utf8" });
      assert.equal(res.status, 0, `${id}.R parses in R: ${res.stderr}`);
    }
  }
});

test("collapsed triangles sized by species, groups from a column, and the mammal examples", async () => {
  const { groupsByColumn } = await import("../src/core/treestats.js");
  const { figureToR } = await import("../src/core/rcode.js");
  const tree = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/simulated_48taxa.tre", "utf8"))[0].tree)));
  const table = parseDelimited(readFileSync("public/examples/simulated_48taxa_traits.csv", "utf8"));
  const T = tipNames(tree); const genus = (g) => mrcaByNames(tree, T.filter((x) => x.startsWith(g + "_")));
  const spec = defaultSpec();
  spec.collapsed = { [genus("Antea")]: { label: "A" }, [genus("Hesper")]: { label: "H", species: 40 } };
  const slots = (s) => { const f = renderFigure({ tree, table, spec: s }); return Object.fromEntries(f.geom.tips.filter((t) => t.collapsed).map((t) => [t.id, t])); };
  spec.layout.collapseSize = "fixed"; spec.layout.collapseSlots = 2;
  const fixed = renderFigure({ tree, table, spec });
  spec.layout.collapseSize = "species"; spec.layout.collapsePerSpecies = 1;
  const bySp = renderFigure({ tree, table, spec });
  assert.ok(bySp.height > fixed.height, "species-sized triangles take more room");
  assert.ok(slots(spec)); // renders
  const r = figureToR({ tree, table, spec, fig: bySp, name: "t" });
  assert.match(r, /scaleClade\(p, node = cl\d, scale = 3\.3333?\)/); // Hesper: 40 species over 12 tips
  assert.ok(r.indexOf("scaleClade(p, node = cl") < r.indexOf("p <- collapse("), "every scaleClade comes before the first collapse");
  assert.match(r, /tip_y_all <- /);
  // groups by column
  const rowOf = new Map(table.rows.map((x) => [x.species, x]));
  const hab = groupsByColumn(tree, rowOf, "habitat");
  assert.ok(hab.length === 3 && hab.some((g) => !g.mono));
  // mammal examples load and render
  const mt = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/mammals_upham2019.tre", "utf8"))[0].tree)));
  const mtab = parseDelimited(readFileSync("public/examples/mammals_upham2019.csv", "utf8"));
  assert.equal(tipNames(mt).length, 4065);
  const orders = groupsByColumn(mt, new Map(mtab.rows.map((x) => [x.species, x])), "order");
  assert.equal(orders.length, 27); assert.ok(orders.every((g) => g.mono));
  for (const id of ["mammals", "mammalOrders"]) {
    const f = renderFigure({ tree: mt, table: mtab, spec: presetSpec(id, mt, mtab) });
    assert.ok(!f.error && f.width > 0, id);
  }
});

test("text boxes: wrapped text with an outline, in SVG, PDF and R", async () => {
  const { figureToR } = await import("../src/core/rcode.js");
  const tree = assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/simulated_48taxa.tre", "utf8"))[0].tree)));
  const spec = defaultSpec();
  spec.layers = [makeLayer("tipLabels"), makeLayer("textBox", { text: "Source: a long credit line that should wrap onto more than one line", x: 20, y: 20, width: 90, stroke: "#333333", fill: "#EEEEEE", radius: 3 })];
  const fig = renderFigure({ tree, table: null, spec });
  const svg = sceneToSVG(fig);
  assert.ok((svg.match(/<text[^>]*>[^<]*(credit|wrap|line)/g) || []).length >= 2, "wrapped into several lines");
  const meta = fig.silhouettes.find((m) => m.kind === "text");
  assert.equal(meta.box[0], 20); assert.equal(meta.box[2], 90);
  assert.ok(sceneToPDF(fig).output().length > 1000);
  const r = figureToR({ tree, table: null, spec, fig, name: "t" });
  assert.match(r, /# text box/); assert.match(r, /annotate\("rect"/); assert.match(r, /Source: a long credit/);
});

test("colour schemes from hex codes feed categorical and numeric scales", async () => {
  const { parseHexList, scaleCfg, makeColorScale } = await import("../src/core/scales.js");
  assert.deepEqual(parseHexList("#e69f00, 56B4E9\n#abc https://coolors.co/264653-2a9d8f"), ["#E69F00", "#56B4E9", "#AABBCC", "#264653", "#2A9D8F"]);
  const S = { scales: { habitat: { palette: "custom:Mine" } }, palettes: [{ name: "Mine", colors: ["#111111", "#222222"] }], defaultPalette: "Mine" };
  const d = makeColorScale(["a", "b", "c"], "discrete", scaleCfg(S, "habitat"));
  assert.deepEqual(Object.values(d.map), ["#111111", "#222222", "#111111"]);
  const other = makeColorScale(["x", "y"], "discrete", scaleCfg(S, "other")); // default scheme for columns without a palette
  assert.equal(other.map.x, "#111111");
  const c = makeColorScale([0, 1], "continuous", { ...scaleCfg({ ...S, scales: { m: { palette: "custom:Mine" } } }, "m") });
  assert.equal(c.fn(0), "#111111"); assert.equal(c.fn(1), "#222222");
});

test("ancestral states from R: ape node numbers, tip pairs, and Brownian intervals that match fastAnc", async () => {
  const { parseAncTable, resolveAnc } = await import("../src/core/ancimport.js");
  const { figureToR } = await import("../src/core/rcode.js");
  const text = readFileSync("public/examples/simulated_48taxa.tre", "utf8");
  const original = parseTreeText(text)[0].tree;
  const tree = assignIds(ladderize(assignIds(parseTreeText(text)[0].tree)));
  // fastAnc(CI = TRUE) output, rows named by ape node number; the tree's node labels are support values
  const anc = parseAncTable(readFileSync("test/fixtures/temp_fastAnc.csv", "utf8"), { currentTree: tree, originalTree: original });
  assert.equal(anc.entries.length, 47); assert.equal(anc.byNumber, 47);
  const rows = resolveAnc(tree, anc);
  assert.equal(rows.size, 47, "every node found once");
  assert.ok(Math.abs(rows.get(tree.id).temp - 17.18907) < 1e-4, "root row lands on the root");
  // the in-app Brownian estimates and intervals are the same as phytools::fastAnc
  const vals = new Map(parseDelimited(readFileSync("public/examples/simulated_48taxa_traits.csv", "utf8")).rows.map((r) => [r.species, r.mean_temp_C]));
  const bm = continuousASR(tree, vals);
  rows.forEach((r, id) => { assert.ok(Math.abs(bm.values.get(id) - r.temp) < 1e-6); assert.ok(Math.abs(bm.ci.get(id)[0] - r.lower) < 1e-6); });
  // ancr() probabilities: pies from imported probability columns, also in the R export
  const probs = parseAncTable(readFileSync("test/fixtures/habitat_ARD.csv", "utf8"), { currentTree: tree, originalTree: original });
  assert.deepEqual(probs.probColumns, ["Desert", "Forest", "Grassland"]);
  const table = parseDelimited(readFileSync("public/examples/simulated_48taxa_traits.csv", "utf8"));
  const spec = defaultSpec();
  spec.layers = [makeLayer("tipLabels"), makeLayer("pies", { source: "imported", column: "habitat" }), makeLayer("ancValues", { source: "model", column: "mean_temp_C", labels: "valueCI" })];
  const fig = renderFigure({ tree, table, spec, anc: probs });
  assert.equal((sceneToSVG(fig).match(/id="pie-node-/g) || []).length, 47);
  assert.ok((sceneToSVG(fig).match(/id="anc-node-/g) || []).length >= 46);
  const r = figureToR({ tree, table, spec, fig, name: "t", anc: probs });
  assert.match(r, /anc_df <- data\.frame\(node = c\(node_of/); assert.match(r, /fastAnc\(phy_av, x_av\[phy_av\$tip\.label\], CI = TRUE\)/);
  // tip pairs work too
  const pair = parseAncTable("node,v\nAntea_orcius|Antea_neulus,3\n", { currentTree: tree });
  assert.equal(resolveAnc(tree, pair).get(mrcaByNames(tree, ["Antea_orcius", "Antea_neulus"])).v, "3");
});
