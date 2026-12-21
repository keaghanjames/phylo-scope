// Writes an R script that redraws the current figure with ggtree (plus ggnewscale,
// phytools and rphylopic where the figure needs them). The script is self-contained:
// the tree and the data are embedded, and positions set in points on the page are converted to
// tree units at the figure's size.
import * as d3 from "d3";
import { walk, isTip, descendantTips, supportOf, clone } from "./tree.js";
import { joinTipData } from "./render.js";
import { makeColorScale, hex, scaleCfg } from "./scales.js";
import { GEO } from "./geo.js";
import { textWidth } from "./metrics.js";

const PT_PER_MM = 72 / 25.4;
const rs = (s) => JSON.stringify(String(s ?? "")); // R double-quoted string
const bt = (s) => "`" + String(s).replace(/`/g, "") + "`"; // R backtick name
const num = (v, d = 4) => (v == null || !isFinite(v) ? "NA" : String(+Number(v).toPrecision(d)));
const safe = (s) => String(s).replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "x$1") || "x";
const RAW = (s) => { // R raw string with a delimiter that can't clash
  let dash = "---"; while (String(s).includes(")" + dash + '"')) dash += "-";
  return `r"${dash}(${s})${dash}"`;
};
const fmtNum = (v) => (Math.abs(v) >= 1000 ? d3.format(",")(v) : String(+v.toPrecision(6)));
const SHAPES = { circle: 21, square: 22, diamond: 23, triangle: 24, "triangle-down": 25 };
const FAMILY = { Helvetica: "sans", Times: "serif", Courier: "mono" };

export function figureToR({ tree, table, spec, fig, name = "figure", build = "", anc = null }) {
  const S = spec;
  const g = fig.geom || {};
  const layers = S.layers.filter((l) => l.visible);
  const pkgs = new Set(["ggtree", "treeio", "ggplot2", "ape"]);
  let tagged = false; // a text box drawn as the plot's tag
  const notes = [];
  const out = [];
  const w = (...lines) => out.push(...lines);
  const lay = S.layout;
  const polar = lay.type === "circular" || lay.type === "fan";
  const unrooted = lay.type === "unrooted" || lay.type === "daylight";
  const fontSize = S.font.size;
  const family = FAMILY[S.font.family] || "sans";

  // ---------------------------------------------------------------- tree
  // ggtree draws the first tip at the bottom, so children are written in reverse (and ggtree is
  // told not to ladderize) to keep phyloScope's top-to-bottom order. Circular layouts start at the
  // first tip and run anticlockwise in both, so their order is kept as it is.
  const t2 = clone(tree);
  let anySupport = false;
  walk(t2, (n) => {
    if (n.children?.length && !polar) n.children.reverse();
    if (!isTip(n)) {
      const s = supportOf(n, "auto");
      if (s != null) { n.annotations = { ...(n.annotations || {}), support: s }; anySupport = true; }
      if (n.name && !isNaN(Number(n.name))) n.name = "";
    }
  });
  let hasAnn = false; walk(t2, (n) => { if (n.annotations && Object.keys(n.annotations).length) hasAnn = true; });
  const nwk = writeNewick(t2, hasAnn);
  const fullTips = []; walk(tree, (n) => { if (isTip(n)) fullTips.push(n.name); });
  const N = fullTips.length;
  // ggtree's y for each tip: rectangular layouts run bottom-up (children were reversed above), circular
  // ones keep phyloScope's order. With collapsed or stretched clades the app's slot positions are used.
  const slotsN = g.nSlots || N;
  const yOfTip = new Map((g.tips && g.tips.length ? g.tips.map((t) => [t.name, polar ? t.pos + 0.5 : slotsN + 0.5 - t.pos]) : fullTips.map((nm, i) => [nm, polar ? i + 1 : N - i])));

  // ---------------------------------------------------------------- data
  const join = joinTipData(tree, table);
  const colsUsed = new Set();
  layers.forEach((l) => {
    ["column", "colorBy", "labelColumn"].forEach((k) => { if (l[k]) colsUsed.add(l[k]); });
    if (Array.isArray(l.columns)) l.columns.forEach((c) => colsUsed.add(c));
  });
  if (S.branches.colorMode === "asr" && S.branches.colorColumn) colsUsed.add(S.branches.colorColumn);
  const colInfo = (c) => table?.columns.find((x) => x.name === c);
  const cols = [...colsUsed].filter((c) => colInfo(c));
  const scales = new Map();
  cols.forEach((c) => {
    const info = colInfo(c);
    const sc = makeColorScale([...join.map.values()].map((r) => r[c]), info.type, scaleCfg(S, c));
    scales.set(c, sc);
  });
  const sv = (c) => "dat$" + bt(c);

  // ---------------------------------------------------------------- geometry: page points -> tree units
  const kx = g.kx || 1; // points per tree unit along the depth axis
  const uPerPt = 1 / kx;
  const treeSpanPt = (g.maxDepth || 1) * kx;
  const tipsDisp = (g.tips || []).filter((t) => !t.collapsed && yOfTip.has(t.name));
  const yAtPos = (pos) => { // ggtree y for a position along our tip axis
    if (!tipsDisp.length) return polar ? pos + 0.5 : slotsN + 0.5 - pos;
    let a = tipsDisp[0], b = tipsDisp[tipsDisp.length - 1];
    for (let i = 0; i < tipsDisp.length - 1; i++) if (pos >= tipsDisp[i].pos && pos <= tipsDisp[i + 1].pos) { a = tipsDisp[i]; b = tipsDisp[i + 1]; break; }
    const ya = yOfTip.get(a.name), yb = yOfTip.get(b.name);
    return b.pos === a.pos ? ya : ya + (pos - a.pos) * (yb - ya) / (b.pos - a.pos);
  };
  function pageToData(x, y) {
    if (g.kind === "cart") {
      let u, v;
      switch (g.dir) {
        case "left": u = g.x0 + g.uSpan - x; v = y - g.y0; break;
        case "down": u = y - g.y0; v = x - g.x0; break;
        case "up": u = g.y0 + g.uSpan - y; v = x - g.x0; break;
        default: u = x - g.x0; v = y - g.y0;
      }
      return [u / kx - (g.rootEdgeUnits || 0), yAtPos(v / g.ky)];
    }
    if (g.kind === "polar") {
      const dx = x - g.cx, dy = g.cy - y;
      const r = Math.hypot(dx, dy);
      let th = Math.atan2(dy, dx);
      while (th < g.start) th += 2 * Math.PI;
      const pos = (th - g.start) / g.span * g.nSlots;
      return [(r - g.r0) / kx, yAtPos(pos)];
    }
    return null;
  }
  const slotPt = g.kind === "polar" ? ((g.r0 || 0) + treeSpanPt) * Math.abs(g.span || 1) / (g.nSlots || 1) : (g.ky || 10);
  const fs = (pt) => num(pt, 3);

  // ---------------------------------------------------------------- header
  w(`# ${name}: ggtree script written by phyloScope 2.0${build ? " (build " + build + ")" : ""}`,
    "# It redraws the figure from phyloScope with ggtree. The tree and data are embedded below,",
    "# so the script runs on its own. Positions set in points in phyloScope are converted to tree",
    "# units at the figure's size (see `u`), so a figure at another size may need small nudges.",
    "#");
  const headerAt = out.length;

  w("", "# ---- Tree ----------------------------------------------------------------");
  if (hasAnn) {
    w(`tree_text <- ${RAW("#NEXUS\nbegin trees;\n  tree figure = [&R] " + nwk + "\nend;")}`,
      "tree_file <- tempfile(fileext = \".tre\")",
      "writeLines(tree_text, tree_file)",
      "tree <- read.beast(tree_file)   # keeps node annotations (support, HPD intervals, ...)",
      "phy <- as.phylo(tree)");
  } else {
    w(`tree <- read.tree(text = ${RAW(nwk)})`, "phy <- tree");
  }
  w("node_of <- function(tips) if (length(tips) == 1) match(tips, phy$tip.label) else getMRCA(phy, tips)",
    "",
    "# Unit helpers: phyloScope works in points; ggplot2 sizes are in mm",
    "ps_pt <- function(x) x / ggplot2::.pt                 # text and point sizes",
    "ps_lw <- function(x) x / ggplot2::.pt * 96 / 72       # line widths",
    `u <- ${num(uPerPt, 5)}   # tree units per point on the page at this figure size`);

  if (cols.length) {
    const rows = [...join.map.entries()].map(([tip, r]) => [tip, ...cols.map((c) => r[c])]);
    const esc = (v) => (v == null || v === "" ? "NA" : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
    const csv = [["label", ...cols].map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
    w("", "# ---- Data (one row per tip; the first column matches the tree's tip labels) ----",
      `dat <- read.csv(text = ${RAW(csv)},`,
      "  check.names = FALSE, na.strings = c(\"NA\", \"\"), stringsAsFactors = FALSE)");
    cols.forEach((c) => {
      const sc = scales.get(c);
      if (sc.type === "discrete") {
        const labs = sc.levels.map((l) => sc.labelOf(l));
        const renamed = labs.some((l, i) => l !== sc.levels[i]);
        w(`${sv(c)} <- factor(${sv(c)}, levels = c(${sc.levels.map(rs).join(", ")})${renamed ? `,\n  labels = c(${labs.map(rs).join(", ")})` : ""})`,
          `pal_${safe(c)} <- c(${sc.levels.map((l) => `${rs(sc.labelOf(l))} = ${rs(sc.map[l])}`).join(", ")})`);
      } else {
        const stops = d3.range(9).map((i) => { const t = i / 8; const v = sc.log ? Math.pow(10, Math.log10(sc.min) + t * (Math.log10(sc.max) - Math.log10(sc.min))) : sc.min + t * (sc.max - sc.min); return sc.fn(v); });
        w(`grad_${safe(c)} <- c(${stops.map(rs).join(", ")})   # ${sc.palette}${sc.reverse ? ", reversed" : ""}`);
      }
    });
  }
  const scaleLine = (aes, c, title = c) => {
    const sc = scales.get(c); if (!sc) return "";
    if (sc.type === "discrete") return `scale_${aes}_manual(values = pal_${safe(c)}, name = ${rs(title)}, na.value = ${rs(sc.na)}, drop = TRUE)`;
    return `scale_${aes}_gradientn(colours = grad_${safe(c)}, limits = c(${num(sc.min, 6)}, ${num(sc.max, 6)}), name = ${rs(title)}, na.value = ${rs(sc.na)}${sc.log ? ", trans = \"log10\"" : ""})`;
  };

  // ---------------------------------------------------------------- ancestral states for branch colours
  const br = S.branches;
  let branchAes = "";
  let branchScale = "";
  const asrCol = br.colorMode === "asr" && br.colorColumn && scales.get(br.colorColumn) ? br.colorColumn : null;
  if (asrCol) {
    pkgs.add("phytools");
    const sc = scales.get(asrCol);
    const a = "asr_" + safe(asrCol);
    w("", `# ---- Ancestral states of ${asrCol} for the branch colours ----`,
      "# Maps nodes of a tree pruned to tips with data back onto the full tree",
      "map_nodes <- function(full, pruned) { n <- Ntip(pruned); sapply((n + 1):(n + pruned$Nnode), function(k) getMRCA(full, extract.clade(pruned, k)$tip.label)) }");
    if (sc.type === "continuous") {
      w(`x <- setNames(${sc.log ? "log10(" + sv(asrCol) + ")" : sv(asrCol)}, dat$label); x <- x[!is.na(x)]`,
        "phy_x <- keep.tip(phy, names(x))",
        "anc <- fastAnc(phy_x, x[phy_x$tip.label])   # Brownian motion, maximum likelihood",
        `node_vals <- data.frame(node = c(match(names(x), phy$tip.label), map_nodes(phy, phy_x)), ${a} = ${sc.log ? "10^" : ""}c(x, anc))`,
        "tree <- full_join(tree, node_vals, by = \"node\")");
      // ggtree blends colours along branches only for rectangular, slanted and circular layouts
      if (["rectangular", "slanted", "circular", "fan"].includes(lay.type)) branchAes = `aes(colour = ${a}), continuous = "colour"`;
      else {
        branchAes = `aes(colour = ${a})`;
        notes.push("ggtree can't blend colours along rounded, curved or elliptic branches, so each branch takes the value at its end node.");
      }
      branchScale = scaleLine("colour", asrCol);
    } else {
      w(`states <- setNames(as.character(${sv(asrCol)}), dat$label)`,
        `lev <- levels(${sv(asrCol)})`,
        "# tips without data get equal prior probabilities",
        "X <- t(sapply(phy$tip.label, function(t) { s <- states[t]; if (is.na(s)) rep(1 / length(lev), length(lev)) else as.numeric(lev == s) }))",
        "colnames(X) <- lev",
        "fit <- fitMk(phy, X, model = \"ER\")   # Mk model, equal rates",
        "anc <- ancr(fit)$ace                  # marginal probabilities at internal nodes",
        "anc <- anc[as.character((Ntip(phy) + 1):(Ntip(phy) + Nnode(phy))), , drop = FALSE]   # internal nodes only",
        `node_vals <- data.frame(node = seq_len(Ntip(phy) + Nnode(phy)), ${a} = factor(c(states[phy$tip.label], lev[apply(anc, 1, which.max)]), levels = lev))`,
        "tree <- full_join(tree, node_vals, by = \"node\")");
      branchAes = `aes(colour = ${a})`;
      branchScale = `scale_colour_manual(values = pal_${safe(asrCol)}, name = ${rs(asrCol)}, na.value = ${rs(br.color)})`;
    }
  } else if (br.colorMode === "annotation" && br.colorAnnotation) {
    branchAes = `aes(colour = ${bt(br.colorAnnotation)})`;
    notes.push(`Branch colours use the node annotation "${br.colorAnnotation}" with ggplot2's default colours.`);
  }
  // clade highlights drawn as coloured branches
  const branchClades = layers.filter((l) => l.type === "highlight" && l.style === "branches" && l.nodeId != null);
  if (branchClades.length && !branchAes) {
    w("", "# ---- Clades with coloured branches ----");
    w(`tree <- groupClade(tree, .node = c(${branchClades.map((l) => `node_of(c(${tipPair(l.nodeId)}))`).join(", ")}))   # groups 1, 2, ... in this order; 0 is the rest`);
    branchAes = "aes(colour = group)";
    branchScale = `scale_colour_manual(values = c("0" = ${rs(hex(br.color))}, ${branchClades.map((l, i) => `"${i + 1}" = ${rs(hex(l.fill))}`).join(", ")}), guide = "none")`;
  }

  // text angle for a clade label on a circular tree: radial, flipped on the left so it never reads upside down
  function polarAngle(id, tangential = false) {
    let node = null; walk(tree, (n) => { if (n.id === id) node = n; });
    const names = new Set(node ? descendantTips(node).map((t) => t.name) : []);
    const ps = (g.tips || []).filter((t) => names.has(t.name)).map((t) => t.pos);
    if (!ps.length) return "";
    const mid = (Math.min(...ps) + Math.max(...ps)) / 2;
    let deg = ((g.start + mid / g.nSlots * g.span) * 180 / Math.PI) % 360; if (deg < 0) deg += 360;
    if (tangential) { const down = deg > 180; return `, angle = ${num(down ? deg + 90 : deg - 90, 4)}, hjust = 0.5, vjust = ${down ? 1 : 0}`; }
    const flip = deg > 90 && deg < 270;
    return `, angle = ${num(flip ? deg - 180 : deg, 4)}, hjust = ${flip ? 1 : 0}, vjust = 0.5`;
  }
  function tipPair(id) {
    let node = null; walk(tree, (n) => { if (n.id === id) node = n; });
    if (!node) return "NA";
    const tips = descendantTips(node).map((t) => t.name);
    return (tips.length === 1 ? [tips[0]] : [tips[0], tips[tips.length - 1]]).map(rs).join(", ");
  }

  // ---------------------------------------------------------------- base tree
  const layoutName = { rectangular: "rectangular", roundrect: "roundrect", slanted: "slanted", curved: "ellipse", ellipse: "ellipse", circular: "circular", fan: "fan", unrooted: "equal_angle", daylight: "daylight" }[lay.type] || "rectangular";
  if (lay.type === "curved") notes.push("ggtree has no S-curved branches; the script uses its closest style, \"ellipse\".");
  w("", "# ---- Figure ---------------------------------------------------------------");
  const args = [`tree`];
  const lowSup = br.lowSupport?.enabled && anySupport;
  if (lowSup) {
    let mx = 0; walk(tree, (n) => { const v = supportOf(n, "auto"); if (v != null) mx = Math.max(mx, v); });
    const thr = (br.lowSupport.threshold ?? 0.7) * (mx > 1.0001 && (br.lowSupport.threshold ?? 0.7) <= 1 ? 100 : 1);
    const lt = `linetype = I(ifelse(!isTip & !is.na(support) & support < ${num(thr, 6)}, "dashed", "solid"))`;
    branchAes = branchAes ? branchAes.replace(/^aes\(/, `aes(${lt}, `) : `aes(${lt})`;
  }
  if (branchAes) args.push(branchAes);
  args.push(`layout = ${rs(layoutName)}`);
  if (lay.type === "fan") args.push(`open.angle = ${num(lay.openAngle, 4)}`);
  if (lay.branchLengths !== "lengths") args.push("branch.length = \"none\"");
  args.push("ladderize = FALSE");
  args.push(`linewidth = ps_lw(${num(br.width, 3)})`);
  if (!/colour =/.test(branchAes)) args.push(`colour = ${rs(hex(br.color))}`);
  w(`p <- ggtree(${args.join(", ")})`);
  if (cols.length) w("p <- p %<+% dat   # attach the data to the tips");
  if (branchScale) w(`p <- p + ${branchScale}`);
  let usedColour = !!branchAes, usedFill = false;
  const newColour = () => { if (usedColour) { pkgs.add("ggnewscale"); w("p <- p + new_scale_colour()"); } usedColour = true; };
  const newFill = () => { if (usedFill) { pkgs.add("ggnewscale"); w("p <- p + new_scale_fill()"); } usedFill = true; };

  const axis = layers.find((l) => l.type === "timeAxis");
  const geoL = layers.find((l) => l.type === "geoScale");
  // Time is shown by relabelling the axis (x stays distance from the root): revts() would move
  // ggtreeExtra's tracks to the wrong side of the tree.
  if (lay.direction === "left" && !polar && !unrooted) w("p <- p + scale_x_reverse()");
  if (lay.direction === "down" && !polar && !unrooted) w("p <- p + coord_flip() + scale_x_reverse() + scale_y_reverse()");
  if (lay.direction === "up" && !polar && !unrooted) w("p <- p + coord_flip() + scale_y_reverse()");
  if (polar && lay.rotation) w(`p <- rotate_tree(p, ${num(lay.rotation, 4)})`);
  if (polar && lay.innerRadius) w(`p <- p + xlim(${num(-(g.r0 || 0) / kx, 4)}, NA)   # empty centre`);

  // stretched clades, then collapsed clades: every scaleClade() must run before the first collapse()
  Object.entries(S.scaled || {}).forEach(([id, f]) => {
    const pair = tipPair(Number(id)); if (pair === "NA" || f === 1) return;
    w(`p <- scaleClade(p, node = node_of(c(${pair})), scale = ${num(f, 3)})`);
  });
  const colls = [];
  Object.entries(S.collapsed || {}).forEach(([id, c]) => {
    const pair = tipPair(Number(id)); if (pair === "NA") return;
    let node = null; walk(tree, (x) => { if (x.id === Number(id)) node = x; });
    const nTips = descendantTips(node).length;
    const nSp = Number(c.species) > 0 ? Number(c.species) : nTips;
    const slots = lay.collapseSize === "species" ? Math.max(1, nSp * (lay.collapsePerSpecies ?? 1)) : (lay.collapseSlots || 2);
    colls.push({ v: `cl${colls.length + 1}`, pair, c, sc: slots / nTips, nSp, slots });
  });
  const anyScaled = Object.values(S.scaled || {}).some((f) => f !== 1) || colls.some((c) => Math.abs(c.sc - 1) > 1e-6);
  if (colls.length) {
    w("# collapsed clades: each is first rescaled so its triangle has the height it has in phyloScope");
    colls.forEach(({ v, pair, sc, nSp, slots }) => {
      w(`${v} <- node_of(c(${pair}))`);
      if (Math.abs(sc - 1) > 1e-6) w(`p <- scaleClade(p, node = ${v}, scale = ${num(sc, 4)})   # ${lay.collapseSize === "species" ? `sized for ${nSp} species` : `${num(slots, 3)} tips tall`}`);
    });
  }
  if (anyScaled) w("p$data$y <- p$data$y - min(p$data$y[p$data$isTip]) + 1   # scaleClade() leaves a gap below the tree; close it");
  w("tip_y_all <- with(subset(p$data, isTip), setNames(y, label))   # every tip, before collapse() hides some");
  if (colls.length) {
    colls.forEach(({ v, c, nSp }) => {
      w(`p <- collapse(p, node = ${v}, mode = ${rs(lay.collapseShape || "max")}, fill = ${rs(hex(c.fill || "#BDBDBD"))}, colour = ${rs(hex(br.color))})`,
        `p <- p + annotate("text", x = max(p$data$x[p$data$isTip], na.rm = TRUE), y = p$data$y[p$data$node == ${v}], label = ${rs(c.label || `${nSp} spp.`)}, hjust = ${lay.direction === "left" ? 1.1 : -0.1}, size = ps_pt(${fs(fontSize)}), family = ${rs(family)})`);
    });
  }
  w("tip_y <- with(subset(p$data, isTip & !is.na(x)), setNames(y, label))   # tip positions, used to place tracks and labels",
    "y_top <- max(p$data$y, na.rm = TRUE) + 0.5   # top edge of the tree");

  // time axis background bands / grid
  const ticks = (() => {
    if (!axis || unrooted) return [];
    const depth = g.maxDepth - (g.rootEdgeUnits || 0);
    const rootAge = axis.mode === "time" && axis.rootAge ? axis.rootAge : depth;
    return d3.scaleLinear().domain([0, rootAge]).nice(axis.ticks || 5).ticks(axis.ticks || 5).filter((t) => t <= rootAge + 1e-9).map((t) => ({ t, x: axis.mode !== "time" ? t : depth - t * depth / rootAge }));
  })();
  if (axis && axis.grid !== "none" && ticks.length) {
    w("# background guides from the time axis (moved under the tree)",
      "under <- function(p) { n <- length(p$layers); p$layers <- p$layers[c(n, seq_len(n - 1))]; p }");
    if (axis.grid === "bands") {
      const sorted = [...ticks].sort((a, b) => a.x - b.x);
      for (let i = 0; i < sorted.length - 1; i += 2) w(`p <- under(p + annotate("rect", xmin = ${num(sorted[i].x, 6)}, xmax = ${num(sorted[i + 1].x, 6)}, ymin = 0.5, ymax = y_top, fill = ${rs(hex(axis.gridColor))}, alpha = 0.5))`);
    } else {
      w(`p <- under(p + geom_vline(xintercept = c(${ticks.map((t) => num(t.x, 6)).join(", ")}), colour = ${rs(hex(axis.gridColor))}, linewidth = ps_lw(0.4)${axis.grid === "dashed" ? ", linetype = \"dashed\"" : ""}))`);
    }
  }

  // ---------------------------------------------------------------- layers
  const tipLayer = layers.find((l) => l.type === "tipLabels");
  const tipFont = tipLayer?.fontSize || fontSize;
  let maxU = Math.max(treeSpanPt, (g.labelsEndU ?? 0) + 2), minY = 0.5; // extents of text drawn outside the data, so nothing is clipped
  let trk = 0;
  const labelsEndPt = (g.labelsEndU ?? treeSpanPt) - treeSpanPt; // points from the deepest tip to the end of the labels
  const silCode = [];
  const lateCode = [];

  layers.forEach((l) => {
    switch (l.type) {
      case "tipLabels": {
        const face = l.italic && l.bold ? "bold.italic" : l.italic ? "italic" : l.bold ? "bold" : "plain";
        const labelAes = l.labelColumn ? bt(l.labelColumn) : l.underscores ? "gsub(\"_\", \" \", label)" : "label";
        const a = [`aes(label = ${labelAes}${l.colorBy && scales.get(l.colorBy) ? `, colour = ${bt(l.colorBy)}` : ""})`,
          `size = ps_pt(${fs(tipFont)})`, `fontface = ${rs(face)}`, `family = ${rs(family)}`, `offset = ${num(l.offset, 3)} * u`];
        if (!(l.colorBy && scales.get(l.colorBy))) a.push(`colour = ${rs(hex(l.color))}`);
        if (!polar && !unrooted && (!lay.direction || lay.direction === "right")) a.push("angle = 0");
        if (!polar && !unrooted && lay.direction === "left") a.push("angle = 0", "hjust = 1");
        if (!polar && !unrooted && lay.direction === "down") a.push("angle = -90", "hjust = 0");
        if (!polar && !unrooted && lay.direction === "up") a.push("angle = 90", "hjust = 0");
        if (l.align) a.push("align = TRUE", `linetype = ${l.leader === "none" ? "NA" : rs(l.leader === "dotted" ? "dotted" : l.leader === "dashed" ? "dashed" : "solid")}`, "linesize = ps_lw(0.35)");
        if (l.colorBy && scales.get(l.colorBy)) newColour();
        w("", "# tip labels", `p <- p + geom_tiplab(${a.join(", ")})`);
        if (l.colorBy && scales.get(l.colorBy)) w(`p <- p + ${scaleLine("colour", l.colorBy)}`);
        break;
      }
      case "nodeLabels": {
        let lab;
        if (l.source === "support") lab = anySupport ? "support" : "label";
        else if (l.source === "name") lab = "label";
        else if (l.source === "age") lab = "branch.length"; // replaced below
        else lab = bt(l.annotationKey || "label");
        if (l.source === "age") lab = "round(max(x) - x, 2)";
        const val = l.source === "support" && l.percent ? `${lab} * 100` : lab;
        const labExpr = l.decimals != null ? `round(${val}, ${l.decimals})` : val;
        const sub = [];
        if (l.min != null) sub.push(`${lab} >= ${num(l.min, 6)}`);
        if (l.max != null) sub.push(`${lab} <= ${num(l.max, 6)}`);
        const pos = l.position === "below" ? "vjust = 1.4, hjust = 1.1" : l.position === "center" ? "vjust = 0.5, hjust = 0.5" : "vjust = -0.5, hjust = 1.1";
        w("", "# node labels", `p <- p + geom_nodelab(aes(label = ${labExpr}${sub.length ? `, subset = !isTip & ${sub.join(" & ")}` : ""}), size = ps_pt(${fs(l.fontSize || fontSize * 0.85)}), colour = ${rs(hex(l.color))}, family = ${rs(family)}, ${pos})`);
        break;
      }
      case "supportSymbols": {
        const col = l.key === "auto" ? (anySupport ? "support" : null) : bt(l.key);
        if (!col) { notes.push("Support symbols were skipped: the tree has no support values."); break; }
        let maxSup = 0; walk(tree, (n) => { const s = supportOf(n, l.key); if (s != null) maxSup = Math.max(maxSup, s); });
        const k = (l.percentScale === "auto" ? maxSup > 1.0001 : l.percentScale === true || l.percentScale === "percent") ? 100 : 1;
        const th = [...l.thresholds].sort((a, b) => b.min - a.min);
        const breaks = [...th.map((t) => t.min * k).reverse(), Infinity];
        const labels = [...th].reverse().map((t) => t.label);
        const fills = [...th].reverse().map((t) => hex(t.fill));
        newFill();
        w("", "# support symbols, one class per threshold",
          `p <- p + geom_nodepoint(aes(subset = !isTip & !is.na(${col}) & ${col} >= ${num(th[th.length - 1].min * k, 6)},`,
          `    fill = cut(${col}, breaks = c(${breaks.map((b) => (b === Infinity ? "Inf" : num(b, 6))).join(", ")}), labels = c(${labels.map(rs).join(", ")}), right = FALSE, include.lowest = TRUE)),`,
          `  shape = ${SHAPES[l.shape] || 21}, size = ps_pt(${fs(l.size)}), colour = ${rs(l.stroke === "none" ? "transparent" : hex(l.stroke))}, stroke = ps_lw(${num(l.strokeWidth, 3)}))`,
          `p <- p + scale_fill_manual(values = c(${labels.map((lb, i) => `${rs(lb)} = ${rs(fills[i])}`).join(", ")}), name = "Support"${l.legend ? "" : ", guide = \"none\""})`);
        break;
      }
      case "tipPoints":
      case "nodePoints": {
        const geom = l.type === "tipPoints" ? "geom_tippoint" : "geom_nodepoint";
        const mapped = l.colorBy && scales.get(l.colorBy);
        if (l.type === "nodePoints" && mapped) notes.push("Node points coloured by data use the tips' data only in ggtree; inner nodes stay grey.");
        const sub = l.type === "nodePoints" && !l.includeRoot ? "subset = !isTip & node != rootnode(phy)" : "";
        const aesParts = [mapped ? `fill = ${bt(l.colorBy)}` : "", sub].filter(Boolean);
        if (mapped) newFill();
        w("", `# ${l.type === "tipPoints" ? "tip" : "node"} points`,
          `p <- p + ${geom}(${aesParts.length ? `aes(${aesParts.join(", ")}), ` : ""}shape = ${SHAPES[l.shape] || 21}, size = ps_pt(${fs(l.size)})${mapped ? "" : `, fill = ${rs(hex(l.fill))}`}, colour = ${rs(l.stroke === "none" ? "transparent" : hex(l.stroke))}, stroke = ps_lw(${num(l.strokeWidth, 3)})${l.type === "tipPoints" && l.offset ? `, position = position_nudge(x = ${num(l.offset, 3)} * u)` : ""})`);
        if (mapped) w(`p <- p + ${scaleLine("fill", l.colorBy)}`);
        break;
      }
      case "highlight": {
        if (l.style === "branches" || l.nodeId == null) break;
        const type = l.style === "round" ? "roundrect" : l.style === "gradient" ? "gradient" : "rect";
        const ext = l.extend === "labels" ? Math.max(0, labelsEndPt) : 0;
        w("", `# clade highlight${l.label ? ": " + l.label : ""}`,
          `p <- p + geom_hilight(node = node_of(c(${tipPair(l.nodeId)})), fill = ${rs(hex(l.fill))}, alpha = ${num(l.opacity, 3)}, type = ${rs(type)}${ext ? `, extend = ${num(ext, 4)} * u, align = "right"` : ""}${type === "gradient" ? ", gradient.direction = \"rt\"" : ""})`,
          "p$layers <- p$layers[c(length(p$layers), seq_len(length(p$layers) - 1))]   # draw it under the tree");
        break;
      }
      case "cladeLabel": {
        let pair = l.nodeId != null ? tipPair(l.nodeId) : null;
        if ((!pair || pair === "NA") && Array.isArray(l.tips) && l.tips.length) pair = l.tips.slice(0, 2).map(rs).join(", ");
        if (!pair || pair === "NA") break;
        const uBar = g.clades?.[l.id];
        const offPt = uBar != null ? uBar - treeSpanPt : (labelsEndPt + l.offset);
        const face = l.italic && l.bold ? "bold.italic" : l.italic ? "italic" : l.bold ? "bold" : "plain";
        if (uBar != null) maxU = Math.max(maxU, uBar + l.barWidth / 2 + l.textOffset + (l.rotate ? (l.fontSize || fontSize) * 1.2 : textWidth(l.text, l.fontSize || fontSize, S.font.family, l.italic, l.bold)) + 2);
        const cartRL = g.kind === "cart" && (!lay.direction || lay.direction === "right" || lay.direction === "left");
        if (cartRL && uBar != null) {
          // drawn directly, at the same place as in phyloScope
          const X = (uPt) => num(uPt / kx - (g.rootEdgeUnits || 0), 6);
          w("", `# clade label: ${l.text}`,
            `yr <- range(tip_y_all[c(${pair})]) + c(-0.35, 0.35)`,
            `p <- p + annotate("segment", x = ${X(uBar)}, xend = ${X(uBar)}, y = yr[1], yend = yr[2], colour = ${rs(hex(l.color))}, linewidth = ps_lw(${num(l.barWidth, 3)})) +`,
            `  annotate("text", x = ${X(uBar + l.barWidth / 2 + l.textOffset)}, y = mean(yr), label = ${rs(l.text)}, colour = ${rs(hex(l.color))}, size = ps_pt(${fs(l.fontSize || fontSize)}), fontface = ${rs(face)}, family = ${rs(family)}, ${l.rotate ? "angle = 270, hjust = 0.5, vjust = 0" : "hjust = 0, vjust = 0.5"})`);
          break;
        }
        if (polar) {
          // the bar from geom_cladelab; the text placed here so it sits at the middle of the clade
          w("", `# clade label: ${l.text}`,
            `p <- p + geom_cladelab(node = node_of(c(${pair})), label = "", align = TRUE, offset = ${num(offPt, 4)} * u, barsize = ps_lw(${num(l.barWidth, 3)}), barcolour = ${rs(hex(l.color))})`,
            `p <- p + annotate("text", x = max(p$data$x, na.rm = TRUE) + ${num(offPt + l.textOffset + l.barWidth / 2, 4)} * u, y = mean(range(tip_y_all[c(${pair})])), label = ${rs(l.text)}, colour = ${rs(hex(l.color))}, size = ps_pt(${fs(l.fontSize || fontSize)}), fontface = ${rs(face)}, family = ${rs(family)}${polarAngle(l.nodeId, !!l.rotate)})`);
          break;
        }
        w("", `# clade label: ${l.text}`,
          `p <- p + geom_cladelab(node = node_of(c(${pair})), label = ${rs(l.text)}, align = TRUE, offset = ${num(offPt, 4)} * u, offset.text = ${num(l.textOffset + l.barWidth / 2, 3)} * u,`,
          `  barsize = ps_lw(${num(l.barWidth, 3)}), barcolour = ${rs(hex(l.color))}, textcolour = ${rs(hex(l.color))}, fontsize = ps_pt(${fs(l.fontSize || fontSize)}), fontface = ${rs(face)}, family = ${rs(family)}${l.rotate ? ", angle = 270, hjust = 0.5" : polar ? polarAngle(l.nodeId) : ""})`);
        break;
      }
      case "heatmap":
      case "bars":
      case "dots": {
        // Tracks are drawn with plain ggplot2 geoms at the same positions as in phyloScope
        // (tree units), so they line up exactly and work in rectangular and circular layouts.
        if (unrooted) break;
        const tr = g.tracks?.[l.id]; if (!tr) break;
        const X = (uPt) => num(uPt / kx - (g.rootEdgeUnits || 0), 6);
        const cart = g.kind === "cart" && (!lay.direction || lay.direction === "right" || lay.direction === "left");
        if (l.type === "heatmap") {
          const hcols = (l.columns || []).filter((c) => scales.get(c));
          hcols.forEach((c, ci) => {
            const ua = tr.u0 + ci * (l.cellWidth + l.gap);
            const k = "trk" + (++trk);
            newFill();
            w("", `# heatmap column: ${c}`,
              `${k} <- data.frame(y = tip_y[dat$label], val = ${sv(c)})`,
              `p <- p + geom_tile(data = ${k}, aes(x = ${X(ua + l.cellWidth / 2)}, y = y, fill = val), width = ${num(l.cellWidth, 4)} * u, height = 1,`,
              `  colour = ${l.border === "none" ? "NA" : rs(hex(l.border))}, linewidth = ps_lw(0.25), inherit.aes = FALSE)`,
              `p <- p + ${scaleLine("fill", c)}`);
            if (l.colnames && cart) minY = Math.min(minY, 0.3 - (textWidth(c, fontSize, S.font.family) + 2) / slotPt * (l.colnameAngle ? Math.sin(l.colnameAngle * Math.PI / 180) : 0) - fontSize / slotPt);
            if (l.colnames && cart) w(`p <- p + annotate("text", x = ${X(ua + l.cellWidth / 2)}, y = 0.3, label = ${rs(c)}, angle = ${num(l.colnameAngle || 0, 3)}, hjust = ${l.colnameAngle ? 1 : 0.5}, vjust = ${l.colnameAngle ? 0.5 : 1}, size = ps_pt(${fs(fontSize)}), family = ${rs(family)})`);
          });
        } else {
          const c = l.column; if (!c || !scales.get(c)) break;
          const mapped = l.colorBy && scales.get(l.colorBy);
          const [dlo, dhi] = tr.dom || [0, 1];
          const k = "trk" + (++trk);
          const bx = (v) => `(${num(tr.u0 / kx - (g.rootEdgeUnits || 0), 6)} + (${v} - ${num(dlo, 6)}) / ${num((dhi - dlo) || 1, 6)} * ${num(l.width, 4)} * u)`;
          if (mapped) newFill();
          w("", `# ${l.type === "bars" ? "bar chart" : "dot plot"}: ${c}`,
            `${k} <- subset(data.frame(y = tip_y[dat$label], v = ${sv(c)}${mapped ? `, f = ${sv(l.colorBy)}` : ""}), !is.na(v))`);
          if (l.type === "bars") {
            const hh = num((l.barHeight ?? 0.7) / 2, 3);
            w(`p <- p + geom_rect(data = ${k}, aes(xmin = ${bx("pmax(pmin(0, v), " + num(dlo, 6) + ")")}, xmax = ${bx("pmax(0, v)")}, ymin = y - ${hh}, ymax = y + ${hh}${mapped ? ", fill = f" : ""}),`,
              `  ${mapped ? "" : `fill = ${rs(hex(l.fill))}, `}colour = NA, inherit.aes = FALSE)`);
            if (cart) w(`p <- p + annotate("segment", x = ${bx("max(0, " + num(dlo, 6) + ")")}, xend = ${bx("max(0, " + num(dlo, 6) + ")")}, y = 0.5, yend = y_top, linewidth = ps_lw(0.3))`);
          } else {
            w(`p <- p + geom_point(data = ${k}, aes(x = ${bx("v")}, y = y${mapped ? ", fill = f" : ""}), ${mapped ? "shape = 21, colour = NA" : `colour = ${rs(hex(l.fill))}`}, size = ps_pt(${fs(l.size)}), inherit.aes = FALSE)`);
            if (l.stem) w(`p <- p + geom_segment(data = ${k}, aes(x = ${bx(num(dlo, 6))}, xend = ${bx("v")}, y = y, yend = y), colour = "#999999", linewidth = ps_lw(0.4), inherit.aes = FALSE)`);
          }
          if (mapped) w(`p <- p + ${scaleLine("fill", l.colorBy)}`);
          if (cart && l.axis) {
            const ticks = tr.ticks || [dlo, dhi];
            w(`p <- p + annotate("segment", x = ${bx(num(dlo, 6))}, xend = ${bx(num(dhi, 6))}, y = 0.3, yend = 0.3, linewidth = ps_lw(0.4)) +`,
              `  annotate("segment", x = ${bx(`c(${ticks.map((t) => num(t, 6)).join(", ")})`)}, xend = ${bx(`c(${ticks.map((t) => num(t, 6)).join(", ")})`)}, y = 0.3, yend = 0.1, linewidth = ps_lw(0.4)) +`,
              `  annotate("text", x = ${bx(`c(${ticks.map((t) => num(t, 6)).join(", ")})`)}, y = 0, label = c(${ticks.map((t) => rs(fmtNum(t))).join(", ")}), vjust = 1, size = ps_pt(${fs(fontSize * 0.85)}), family = ${rs(family)})`);
          }
          if (cart && (l.axis || l.title)) minY = Math.min(minY, (l.title ? (l.axis ? -1.6 : -0.2) : 0) - fontSize * 1.3 / slotPt);
          maxU = Math.max(maxU, tr.u0 + l.width + 4);
          if (cart && l.title) w(`p <- p + annotate("text", x = ${bx(num((dlo + dhi) / 2, 6))}, y = ${l.axis ? -1.6 : -0.2}, label = ${rs(c)}, vjust = 1, size = ps_pt(${fs(fontSize)}), family = ${rs(family)})`);
        }
        break;
      }
      case "pies": {
        if (l.source === "imported") {
          if (!anc?.entries?.length) break;
          const cols = l.ancColumn ? null : (anc.probColumns || []);
          let states, rows;
          if (cols && cols.length >= 2) { states = cols; rows = anc.entries.map((e) => ({ e, p: cols.map((c) => Number(e.row[c]) || 0) })); }
          else {
            const col = l.ancColumn || anc.columns.find((c) => c.type === "discrete")?.name; if (!col) break;
            states = [...new Set(anc.entries.map((e) => e.row[col]).filter((v) => v != null).map(String))].sort();
            rows = anc.entries.filter((e) => e.row[col] != null).map((e) => ({ e, p: states.map((st) => (st === String(e.row[col]) ? 1 : 0)) }));
          }
          rows = rows.filter((r) => r.e.tips.length === 2 || l.tips);
          if (!rows.length) break;
          const tsc = l.column && scales.get(l.column);
          const pal = tsc && tsc.type === "discrete" && states.every((st) => st in tsc.map) ? tsc.map : makeColorScale(states, "discrete", scaleCfg(S, l.column || "anc:pies")).map;
          w("", `# ancestral state pies from your file (${anc.name}); nodes found by the tips they span`,
            `anc_df <- data.frame(node = c(${rows.map((r) => `node_of(c(${r.e.tips.map(rs).join(", ")}))`).join(",\n  ")}),`,
            ...states.map((st, i) => `  ${rs(st)} = c(${rows.map((r) => num(r.p[i], 5)).join(", ")})${i < states.length - 1 ? "," : ""}`),
            "  , check.names = FALSE)",
            `pal_anc <- c(${states.map((st) => `${rs(st)} = ${rs(pal[st] || "#999999")}`).join(", ")})`,
            `pies <- nodepie(anc_df, cols = 2:${states.length + 1}, color = pal_anc[colnames(anc_df)[-1]], outline.color = ${rs(hex(l.stroke))}, outline.size = ps_lw(${num(l.strokeWidth, 3)}))`);
          lateCode.push("", "# ancestral state pies, sized against the finished panel", "pies <- lapply(pies, function(g) g + theme(plot.margin = margin(0, 0, 0, 0), legend.position = \"none\"))", "pr <- ggplot_build(p)$layout$panel_params[[1]]",
            `p <- p + geom_inset(pies, width = ${num(4 * l.radius, 4)} * u / diff(pr$x.range), height = ${num(4 * l.radius / slotPt, 4)} / diff(pr$y.range))`);
          break;
        }
        const c = l.column; const sc = scales.get(c);
        if (!sc || sc.type !== "discrete") break;
        pkgs.add("phytools");
        w("", `# ancestral state pies for ${c} (Mk model, equal rates)`,
          `states_p <- setNames(as.character(${sv(c)}), dat$label)`,
          `lev_p <- levels(${sv(c)})`,
          "Xp <- t(sapply(phy$tip.label, function(t) { s <- states_p[t]; if (is.na(s)) rep(1 / length(lev_p), length(lev_p)) else as.numeric(lev_p == s) }))",
          "colnames(Xp) <- lev_p",
          "anc_p <- ancr(fitMk(phy, Xp, model = \"ER\"))$ace",
          "anc_p <- anc_p[as.character((Ntip(phy) + 1):(Ntip(phy) + Nnode(phy))), , drop = FALSE]",
          "anc_df <- data.frame(node = (Ntip(phy) + 1):(Ntip(phy) + Nnode(phy)), anc_p, check.names = FALSE)",
          `pies <- nodepie(anc_df, cols = 2:(length(lev_p) + 1), color = pal_${safe(c)}[lev_p], outline.color = ${rs(hex(l.stroke))}, outline.size = ps_lw(${num(l.strokeWidth, 3)}))`,
          );
        lateCode.push("", "# ancestral state pies, sized against the finished panel", "pies <- lapply(pies, function(g) g + theme(plot.margin = margin(0, 0, 0, 0), legend.position = \"none\"))", "pr <- ggplot_build(p)$layout$panel_params[[1]]",
          `p <- p + geom_inset(pies, width = ${num(4 * l.radius, 4)} * u / diff(pr$x.range), height = ${num(4 * l.radius / slotPt, 4)} / diff(pr$y.range))   # x2: a pie fills about half of its box`);
        if (l.tips) notes.push("Pies at the tips aren't drawn by the script.");
        break;
      }
      case "ancValues": {
        let def = null, valueLabel = l.column || l.ancColumn || "value";
        if (l.source === "imported") {
          if (!anc?.entries?.length || !l.ancColumn) break;
          const es = anc.entries.filter((e) => e.row[l.ancColumn] != null && !isNaN(Number(e.row[l.ancColumn])) && (e.tips.length === 2 || l.tips));
          if (!es.length) break;
          const hasCI = l.lowerColumn && l.upperColumn;
          def = [`av <- data.frame(node = c(${es.map((e) => `node_of(c(${e.tips.map(rs).join(", ")}))`).join(",\n  ")}),`,
            `  value = c(${es.map((e) => num(Number(e.row[l.ancColumn]), 6)).join(", ")})${hasCI ? "," : ")"}`,
            ...(hasCI ? [`  lo = c(${es.map((e) => (e.row[l.lowerColumn] == null ? "NA" : num(Number(e.row[l.lowerColumn]), 6))).join(", ")}),`, `  hi = c(${es.map((e) => (e.row[l.upperColumn] == null ? "NA" : num(Number(e.row[l.upperColumn]), 6))).join(", ")}))`] : [])];
          w("", `# ancestral values from your file (${anc.name}); nodes found by the tips they span`, ...def);
        } else {
          const sc0 = scales.get(l.column); if (!sc0 || sc0.type !== "continuous") break;
          pkgs.add("phytools");
          const lg = sc0.log;
          w("", `# ancestral values of ${l.column}: Brownian motion, maximum likelihood, with 95% intervals (phytools::fastAnc)`,
            "map_nodes <- function(full, pruned) { n <- Ntip(pruned); sapply((n + 1):(n + pruned$Nnode), function(k) getMRCA(full, extract.clade(pruned, k)$tip.label)) }",
            `x_av <- setNames(${lg ? "log10(" + sv(l.column) + ")" : sv(l.column)}, dat$label); x_av <- x_av[!is.na(x_av)]`,
            "phy_av <- keep.tip(phy, names(x_av))",
            "fa <- fastAnc(phy_av, x_av[phy_av$tip.label], CI = TRUE)",
            `av <- data.frame(node = map_nodes(phy, phy_av), value = ${lg ? "10^fa$ace" : "fa$ace"}, lo = ${lg ? "10^fa$CI95[, 1]" : "fa$CI95[, 1]"}, hi = ${lg ? "10^fa$CI95[, 2]" : "fa$CI95[, 2]"})`);
          if (l.tips) notes.push("Ancestral values at the tips aren't drawn by the script.");
        }
        const sc = l.column && scales.get(l.column)?.type === "continuous" ? scales.get(l.column) : makeColorScale(anc?.entries?.map((e) => Number(e.row[l.ancColumn])).filter((v) => isFinite(v)) || [0, 1], "continuous", scaleCfg(S, "anc:" + (l.ancColumn || "")));
        const stops = d3.range(9).map((i) => { const t = i / 8; const v = sc.log ? Math.pow(10, Math.log10(sc.min) + t * (Math.log10(sc.max) - Math.log10(sc.min))) : sc.min + t * (sc.max - sc.min); return sc.fn(v); });
        w("av <- merge(av, p$data[, c(\"node\", \"x\", \"y\")], by = \"node\")");
        if (l.points !== false) {
          newFill();
          w(`p <- p + geom_point(data = av, aes(x, y, fill = value), inherit.aes = FALSE, shape = 21, size = ps_pt(${fs(l.size)}), colour = ${rs(l.stroke === "none" ? "transparent" : hex(l.stroke))}, stroke = ps_lw(${num(l.strokeWidth, 3)})) +`,
            `  scale_fill_gradientn(colours = c(${stops.map(rs).join(", ")}), limits = c(${num(sc.min, 6)}, ${num(sc.max, 6)}), ${sc.log ? "trans = \"log10\", " : ""}name = ${rs(valueLabel)})`);
        }
        if (l.labels && l.labels !== "none") {
          const dg = l.digits != null && l.digits !== "" ? Number(l.digits) : 2;
          const lab = l.labels === "valueCI" ? `ifelse(is.na(av$lo), formatC(av$value, format = "f", digits = ${dg}), sprintf("%s [%s, %s]", formatC(av$value, format = "f", digits = ${dg}), formatC(av$lo, format = "f", digits = ${dg}), formatC(av$hi, format = "f", digits = ${dg})))` : `formatC(av$value, format = "f", digits = ${dg})`;
          if (l.labels === "valueCI") w("if (is.null(av$lo)) { av$lo <- NA; av$hi <- NA }");
          w(`av$label <- ${lab}`,
            `p <- p + geom_text(data = av, aes(x, y, label = label), inherit.aes = FALSE, hjust = 0, vjust = 0, nudge_x = ${num(l.size / 2 + 1.5, 3)} * u, size = ps_pt(${fs(l.fontSize || fontSize * 0.8)}), colour = ${rs(hex(l.labelColor || "#333333"))}, family = ${rs(family)})`);
        }
        break;
      }
      case "hpd": {
        const key = g.hpdKey; if (!key || !hasAnn) break;
        const rkey = key.replace(/95%/, "0.95");
        w("", "# node age bars (95% HPD)", `p <- p + geom_range(range = ${rs(rkey)}, colour = ${rs(hex(l.color))}, alpha = ${num(l.opacity, 3)}, linewidth = ps_lw(${num(l.width, 3)}))`);
        break;
      }
      case "taxaLinks": {
        (l.links || []).forEach((lk) => {
          w(`p <- p + geom_taxalink(taxa1 = ${rs(lk.from)}, taxa2 = ${rs(lk.to)}, colour = ${rs(hex(l.color))}, linewidth = ps_lw(${num(l.width, 3)}), alpha = ${num(l.opacity, 3)}, curvature = ${num(l.curvature, 3)}${l.dashed ? ", linetype = \"dashed\"" : ""})`);
        });
        break;
      }
      case "scaleBar": {
        w("", "# scale bar", `p <- p + geom_treescale(${l.length ? `width = ${num(l.length, 4)}, ` : ""}${l.label && String(l.label).trim() !== String(l.length) ? `label = ${rs(l.label)}, offset.label = -0.8, ` : ""}linesize = ps_lw(${num(l.width, 3)}), fontsize = ps_pt(${fs(fontSize)}))`);
        break;
      }
      case "textBox": {
        const meta = (fig.silhouettes || []).find((s) => s.id === l.id);
        if (!meta || !String(l.text || "").trim()) break;
        const [bx, by, bw, bh] = meta.box;
        const pad = Math.max(0, l.padding ?? 3), size = l.fontSize || fontSize;
        const tl = pageToData(bx, by), br2 = pageToData(bx + bw, by + bh);
        const ax = l.align === "center" ? bx + bw / 2 : l.align === "right" ? bx + bw - pad : bx + pad;
        const at = pageToData(ax, by + pad);
        const face0 = l.italic && l.bold ? "bold.italic" : l.italic ? "italic" : l.bold ? "bold" : "plain";
        const fam0 = l.font ? ({ Helvetica: "sans", Times: "serif", Courier: "mono" }[l.font] || family) : family;
        if (g.kind !== "cart" || !at) {
          // circular and unrooted trees: one text box can be the plot's tag, placed on the page itself
          if (tagged) { notes.push("Only the first text box is drawn by the script for this layout."); break; }
          tagged = true;
          w("", "# text box (as the plot's tag, placed on the page)",
            `p <- p + labs(tag = ${rs((meta.lines || [String(l.text)]).join("\n"))}) + theme(plot.tag.position = c(${num(ax / fig.width, 4)}, ${num(1 - (by + pad) / fig.height, 4)}), plot.tag = element_text(hjust = ${l.align === "center" ? 0.5 : l.align === "right" ? 1 : 0}, vjust = 1, lineheight = ${num((l.lineHeight || 1.25) * 0.85, 3)}, colour = ${rs(hex(l.color))}, size = ${fs(size)}, face = ${rs(face0)}, family = ${rs(fam0)}))`);
          if ((l.fill && l.fill !== "none") || (l.stroke && l.stroke !== "none")) notes.push("A text box's outline and fill aren't drawn by the script for this layout; its text is.");
          break;
        }
        const face = l.italic && l.bold ? "bold.italic" : l.italic ? "italic" : l.bold ? "bold" : "plain";
        const fam = l.font ? ({ Helvetica: "sans", Times: "serif", Courier: "mono" }[l.font] || family) : family;
        w("", `# text box`);
        const hasFill = l.fill && l.fill !== "none", hasStroke = l.stroke && l.stroke !== "none" && l.strokeWidth > 0;
        if ((hasFill || hasStroke) && tl && br2 && g.kind === "cart" && (!lay.direction || lay.direction === "right")) {
          w(`p <- p + annotate("rect", xmin = ${num(tl[0], 6)}, xmax = ${num(br2[0] + (br2[0] - tl[0]) * 0.06, 6)}, ymin = ${num(br2[1] - ((meta.lines || [1]).length * size * 0.15) / (g.ky || 10), 5)}, ymax = ${num(tl[1], 5)}, fill = ${hasFill ? rs(hex(l.fill)) : "NA"}, colour = ${hasStroke ? rs(hex(l.stroke)) : "NA"}, linewidth = ps_lw(${num(hasStroke ? l.strokeWidth : 0, 3)}))`);
        } else if (hasFill || hasStroke) notes.push("A text box's outline and fill aren't drawn by the script for this layout; its text is.");
        if (tl && br2 && g.kind === "cart") w(`p <- p + expand_limits(x = c(${num(tl[0], 6)}, ${num(br2[0], 6)}), y = c(${num(tl[1], 5)}, ${num(br2[1], 5)}))`);
        w(`p <- p + annotate("text", x = ${num(at[0], 6)}, y = ${num(at[1], 5)}, label = ${rs((meta.lines || [String(l.text)]).join("\n"))}, hjust = ${l.align === "center" ? 0.5 : l.align === "right" ? 1 : 0}, vjust = 1, lineheight = ${num((l.lineHeight || 1.25) * 0.85, 3)}, colour = ${rs(hex(l.color))}, size = ps_pt(${fs(size)}), fontface = ${rs(face)}, family = ${rs(fam)})`);
        break;
      }
      case "silhouette": {
        const im = l.image; if (!im) break;
        const meta = (fig.silhouettes || []).find((s) => s.id === l.id);
        const xy = meta ? pageToData(meta.cx, meta.cy) : null;
        if (!xy) { notes.push(`The silhouette "${im.name}" isn't placed by the script for this layout.`); break; }
        const hgt = l.height / slotPt;
        const common = `height = ${num(hgt, 4)}, fill = ${rs(hex(l.fill))}, color = ${l.stroke && l.stroke !== "none" ? rs(hex(l.stroke)) : "NA"}, alpha = ${num(l.opacity, 3)}, horizontal = ${l.flipX ? "TRUE" : "FALSE"}, vertical = ${l.flipY ? "TRUE" : "FALSE"}, angle = ${num(-(l.rotate || 0), 4)}`;
        pkgs.add("rphylopic");
        if (im.source === "phylopic" && im.uuid) {
          silCode.push(`# ${im.name}: ${im.attribution || im.contributor || "unknown creator"}${im.license ? ", " + im.license : ""}`,
            `p <- p + geom_phylopic(data = data.frame(x = ${num(xy[0], 6)}, y = ${num(xy[1], 5)}), aes(x = x, y = y), uuid = ${rs(im.uuid)}, ${common}, inherit.aes = FALSE)`);
        } else if (im.raster) {
          silCode.push(`# ${im.name}: your own PNG; save it as "${safe(im.name)}.png" next to this script`,
            `p <- p + add_phylopic(img = png::readPNG(${rs(safe(im.name) + ".png")}), x = ${num(xy[0], 6)}, y = ${num(xy[1], 5)}, ${common})`);
        } else {
          pkgs.add("rsvg");
          const svgText = silhouetteSVG(im);
          silCode.push(`# ${im.name}: your own SVG, embedded (drawn as an image by rphylopic)`,
            `img_${safe(im.name)} <- rsvg::rsvg(charToRaw(${RAW(svgText)}), height = 600)`,
            `p <- p + add_phylopic(img = img_${safe(im.name)}, x = ${num(xy[0], 6)}, y = ${num(xy[1], 5)}, ${common})`);
        }
        break;
      }
      default: break;
    }
  });

  if (silCode.length) {
    w("", "# ---- Silhouettes (rphylopic) ----", "# rphylopic 1.5 or later; in older versions use ysize = instead of height =", ...silCode);
    const credits = layers.filter((l) => l.type === "silhouette" && l.image?.source === "phylopic");
    if (credits.length) notes.push("Credit PhyloPic silhouettes in the legend: " + credits.map((l) => `${l.image.name}, ${l.image.attribution || l.image.contributor || "unknown"}`).join("; ") + ".");
    if (polar) notes.push("rphylopic images in circular layouts may need nudging.");
  }

  // ---------------------------------------------------------------- axes, geological scale, theme
  if (axis && !unrooted && !polar) {
    const lab = axis.label || (axis.mode === "time" ? "Time" : "Distance");
    if (axis.mode === "time") w("", "# time axis", `p <- p + scale_x_continuous(breaks = c(${ticks.map((t) => num(t.x, 6)).join(", ")}), labels = c(${ticks.map((t) => num(t.t, 6)).join(", ")}), name = ${rs(lab)}) + theme_tree2() +\n  guides(x = guide_axis(cap = "both")) + theme(axis.text.x = element_text(size = ${fs(fontSize)}), axis.title.x = element_text(size = ${fs(fontSize)}))   # axis line stops at the end ticks (ggplot2 >= 3.5)`);
    else w("", "# distance axis", `p <- p + scale_x_continuous(breaks = c(${ticks.map((t) => num(t.x, 6)).join(", ")}), name = ${rs(lab)}) + theme_tree2() +\n  guides(x = guide_axis(cap = "both")) + theme(axis.text.x = element_text(size = ${fs(fontSize)}), axis.title.x = element_text(size = ${fs(fontSize)}))   # axis line stops at the end ticks (ggplot2 >= 3.5)`);
  }
  if (geoL && !polar && !unrooted && (!lay.direction || lay.direction === "right") && (!axis || axis.mode === "time")) {
    // drawn as rectangles under the tips (same ICS table and colours as phyloScope)
    const depth = g.maxDepth - (g.rootEdgeUnits || 0);
    const rootAge = axis?.rootAge || depth;
    const toX = (age) => depth - age * depth / rootAge;
    const h = geoL.height / slotPt;
    const gfs = fontSize * 0.85;
    const rows = [];
    (geoL.levels || ["epoch", "period"]).forEach((lv, i) => {
      const y1 = 0.4 - i * h, y0 = y1 - h;
      (GEO[lv] || []).forEach(([nm, ab, start, end, col]) => {
        if (end >= rootAge) return;
        const a0 = Math.min(start, rootAge), x0 = toX(a0), x1 = toX(end);
        const wPt = (x1 - x0) * kx;
        const lab = geoL.labels === "none" ? "" : textWidth(nm, gfs, S.font.family) + 2 <= wPt ? nm : textWidth(ab, gfs, S.font.family) + 2 <= wPt ? ab : "";
        rows.push([x0, x1, y0, y1, col, lab]);
      });
    });
    if (rows.length) {
      w("", "# geological timescale (ICS 2023), drawn under the tips",
        "geo <- data.frame(",
        `  xmin = c(${rows.map((r) => num(r[0], 6)).join(", ")}),`,
        `  xmax = c(${rows.map((r) => num(r[1], 6)).join(", ")}),`,
        `  ymin = c(${rows.map((r) => num(r[2], 5)).join(", ")}),`,
        `  ymax = c(${rows.map((r) => num(r[3], 5)).join(", ")}),`,
        `  fill = c(${rows.map((r) => rs(r[4])).join(", ")}),`,
        `  label = c(${rows.map((r) => rs(r[5])).join(", ")}))`,
        "p <- p + geom_rect(data = geo, aes(xmin = xmin, xmax = xmax, ymin = ymin, ymax = ymax), fill = geo$fill, colour = \"#000000\", linewidth = ps_lw(0.3), inherit.aes = FALSE) +",
        `  geom_text(data = geo, aes(x = (xmin + xmax) / 2, y = (ymin + ymax) / 2, label = label), size = ps_pt(${fs(gfs)}), family = ${rs(family)}, inherit.aes = FALSE)`);
    }
  } else if (geoL) notes.push("The geological timescale is only written for right-facing rectangular trees with a time axis.");

  if (g.kind === "cart" && !polar && !unrooted) {
    const geoRows = geoL ? (geoL.levels || ["epoch", "period"]).length * geoL.height / slotPt : 0;
    minY = Math.min(minY, 0.4 - geoRows);
    w("", "# room for clade labels and column names, which sit outside the data",
      `p <- p + expand_limits(x = ${num(maxU / kx - (g.rootEdgeUnits || 0), 6)}, y = ${num(minY, 4)})`);
  }
  if (lateCode.length) w(...lateCode);
  const legendPos = S.legend?.show === false ? "none" : (S.legend?.position || "right");
  w("", "# ---- Theme ----",
    `p <- p + theme(text = element_text(family = ${rs(family)}, size = ${num(fontSize, 3)}),`,
    `  legend.position = ${rs(legendPos)}, legend.text = element_text(size = ${num(S.legend?.fontSize || fontSize, 3)}), legend.title = element_text(size = ${num(S.legend?.fontSize || fontSize, 3)}, face = "bold"),`,
    `  legend.key.size = unit(${num(1.3 * (S.legend?.fontSize || fontSize), 3)}, "pt"), legend.key.spacing.y = unit(1, "pt"), legend.margin = margin(0, 0, 0, 0), legend.box.spacing = unit(6, "pt"), legend.spacing.y = unit(4, "pt"),   # compact legends, as in phyloScope, so the tree gets the same width`,
    `  plot.margin = margin(${num(S.page.margin, 3)}, ${num(S.page.margin, 3)}, ${num(S.page.margin, 3)}, ${num(S.page.margin, 3)}, "pt")${S.page.background && S.page.background !== "none" ? `, plot.background = element_rect(fill = ${rs(hex(S.page.background))}, colour = NA)` : ""})`);

  const wmm = num(fig.width / PT_PER_MM, 4), hmm = num(fig.height / PT_PER_MM, 4);
  w("", "# ---- Save at the same size as in phyloScope ----",
    "p",
    `ggsave(${rs(name + ".pdf")}, p, width = ${wmm}, height = ${hmm}, units = "mm")`,
    `ggsave(${rs(name + ".svg")}, p, width = ${wmm}, height = ${hmm}, units = "mm")   # needs svglite`);

  // header: packages and notes
  const bioc = ["ggtree", "treeio", "ggtreeExtra"].filter((p) => pkgs.has(p));
  const cran = [...pkgs].filter((p) => !bioc.includes(p));
  const head = [
    "# Packages (install once):",
    `#   install.packages(c(${[...cran, "BiocManager", "svglite"].map(rs).join(", ")}))`,
    `#   BiocManager::install(c(${bioc.map(rs).join(", ")}))`,
    "# Written for ggtree 3.10+, ggplot2 3.5+.",
    ...(notes.length ? ["#", "# Notes:", ...notes.map((n) => "#   - " + n)] : []),
    "",
    ...["ape", "ggplot2", "ggtree", "treeio", ...[...pkgs].filter((p) => !["ape", "ggplot2", "ggtree", "treeio", "rsvg"].includes(p))].map((p) => `suppressPackageStartupMessages(library(${p}))`),
  ];
  out.splice(headerAt, 0, ...head);
  return out.join("\n") + "\n";
}

function writeNewick(root, withAnn) {
  const q = (name) => {
    if (!name) return "";
    if (/[\s:,();[\]'"]/.test(name)) return "'" + name.replace(/'/g, "''") + "'";
    return name;
  };
  const fv = (v) => (Array.isArray(v) ? "{" + v.map(fv).join(",") + "}" : typeof v === "string" && /[,=\s{}]/.test(v) ? '"' + v.replace(/"/g, "") + '"' : String(v));
  const rec = (n) => {
    let s = n.children?.length ? "(" + n.children.map(rec).join(",") + ")" : "";
    s += q(n.name);
    if (withAnn && n.annotations && Object.keys(n.annotations).length) s += "[&" + Object.entries(n.annotations).map(([k, v]) => k + "=" + fv(v)).join(",") + "]";
    if (n.length != null) s += ":" + n.length;
    return s;
  };
  return rec(root) + ";";
}

function silhouetteSVG(im) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const rec = (n) => {
    const attrs = Object.entries(n.a || {}).filter(([k]) => k !== "data-white").map(([k, v]) => ` ${k}="${esc(v)}"`).join("");
    if (n.t === "g") return `<g${attrs}>${(n.c || []).map(rec).join("")}</g>`;
    return `<${n.t}${attrs} fill="${n.a?.["data-white"] ? "#FFFFFF" : "#000000"}"/>`;
  };
  const [x, y, w, h] = im.viewBox;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${w} ${h}" width="${w}" height="${h}">${im.shapes.map(rec).join("")}</svg>`;
}
