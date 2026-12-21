import { isTip, walk } from "./tree.js";

// Compute abstract layout coordinates for every visible node.
//   depth: distance from root (branch-length units, or edges for cladograms)
//   pos:   position along the tip axis (tip slots, 0 .. nSlots)
// Collapsed clades become pseudo-tips occupying `collapseSlots` slots.
// Clades in `scale` have their tip spacing multiplied (ggtree::scaleClade).
export function computeLayout(root, opts = {}) {
  const {
    branchLengths = "lengths", // "lengths" | "cladogram" | "cladogram-unaligned"
    collapsed = new Set(),
    collapseSlots = 2,
    collapseWidths = null, // optional Map id -> slots (species-proportional triangles)
    scale = new Map(), // id -> factor
    rootEdge = 0,
  } = opts;
  const useLengths = branchLengths === "lengths" && hasAnyLength(root);
  const nodes = new Map(); // id -> {node, parent, depth, pos, tip:boolean, collapsed:boolean, span:[a,b], order}
  const tips = [];
  let cursor = 0;

  // depth pass
  (function rec(n, parent, d, factor) {
    const coll = collapsed.has(n.id) && !isTip(n);
    const f = factor * (scale.get(n.id) || 1);
    const info = { node: n, parentId: parent ? parent.id : null, depth: d, pos: 0, tip: isTip(n) || coll, collapsed: coll, factor: f };
    nodes.set(n.id, info);
    if (info.tip) {
      const w = (coll ? (collapseWidths?.get(n.id) ?? collapseSlots) : 1) * f;
      info.span = [cursor, cursor + w];
      info.pos = cursor + w / 2;
      cursor += w;
      tips.push(info);
      return;
    }
    n.children.forEach((c) => rec(c, n, d + (useLengths ? (c.length || 0) : 1), f));
  })(root, null, rootEdge, 1);

  // pos for internal nodes (midpoint of first and last child), spans
  (function post(n) {
    const info = nodes.get(n.id);
    if (info.tip) return info;
    const kids = n.children.map(post);
    info.pos = (kids[0].pos + kids[kids.length - 1].pos) / 2;
    info.span = [kids[0].span[0], kids[kids.length - 1].span[1]];
    return info;
  })(root);

  let maxDepth = 0;
  nodes.forEach((v) => { maxDepth = Math.max(maxDepth, v.depth); });

  // collapsed clade: record max/min depth of hidden subtree for the triangle
  nodes.forEach((v) => {
    if (!v.collapsed) return;
    let mx = v.depth, mn = Infinity;
    (function rec(n, d) {
      if (isTip(n)) { mx = Math.max(mx, d); mn = Math.min(mn, d); return; }
      n.children.forEach((c) => rec(c, d + (useLengths ? (c.length || 0) : 1)));
    })(v.node, v.depth);
    v.cladeMaxDepth = mx; v.cladeMinDepth = mn;
    maxDepth = Math.max(maxDepth, mx);
  });

  if (branchLengths === "cladogram") {
    // align tips: depth = maxDepth - height(in edges)
    const height = new Map();
    (function h(n) {
      const info = nodes.get(n.id);
      if (info.tip) { height.set(n.id, 0); return 0; }
      const v = 1 + Math.max(...n.children.map(h));
      height.set(n.id, v); return v;
    })(root);
    const H = height.get(root.id);
    nodes.forEach((v, id) => { v.depth = rootEdge + (H - height.get(id)); if (v.collapsed) { v.cladeMaxDepth = v.cladeMinDepth = v.depth + 1; } });
    maxDepth = rootEdge + H + ([...nodes.values()].some((v) => v.collapsed) ? 1 : 0);
  }

  return { nodes, tips, nSlots: cursor, maxDepth, useLengths, rootId: root.id };
}

function hasAnyLength(root) {
  let any = false;
  walk(root, (n, p) => { if (p && n.length > 0) any = true; });
  return any;
}

// Unrooted equal-angle layout (Felsenstein 2004, PHYLIP drawtree), optional daylight passes.
export function unrootedLayout(root, opts = {}) {
  const { branchLengths = "lengths", daylight = 0 } = opts;
  const useLengths = branchLengths === "lengths" && hasAnyLength(root);
  const len = (n) => (useLengths ? (n.length || 0) : 1);
  const nt = new Map();
  (function cnt(n) { const v = isTip(n) ? 1 : n.children.reduce((s, c) => s + cnt(c), 0); nt.set(n.id, v); return v; })(root);
  const total = nt.get(root.id);
  const xy = new Map(); const parentOf = new Map();
  xy.set(root.id, [0, 0]);
  (function place(n, a0) {
    let a = a0;
    const [px, py] = xy.get(n.id);
    n.children.forEach((c) => {
      parentOf.set(c.id, n.id);
      const w = (nt.get(c.id) / total) * 2 * Math.PI;
      const mid = a + w / 2;
      xy.set(c.id, [px + len(c) * Math.cos(mid), py + len(c) * Math.sin(mid)]);
      place(c, a, a + w);
      a += w;
    });
  })(root, 0, 2 * Math.PI);

  // Daylight: at each internal node, rotate its subtrees so the angular gaps ("daylight") between them are equal.
  for (let it = 0; it < daylight; it++) {
    walk(root, (n) => {
      if (isTip(n)) return;
      const center = xy.get(n.id);
      // subtrees around n: its children + (if not root) the rest of the tree via parent
      const groups = n.children.map((c) => subtreeIds(c));
      if (parentOf.has(n.id)) {
        const inside = new Set(subtreeIds(n));
        groups.unshift([...xy.keys()].filter((id) => !inside.has(id))); // parent side stays fixed
      }
      if (groups.length < 2) return;
      const arcs = groups.map((ids) => angularExtent(ids, center, xy));
      if (arcs.some((a) => !a)) return;
      const used = arcs.reduce((s, a) => s + a.width, 0);
      if (used >= 2 * Math.PI) return;
      const gap = (2 * Math.PI - used) / groups.length;
      // keep first group fixed; place others consecutively
      let start = arcs[0].start + arcs[0].width + gap;
      for (let g = 1; g < groups.length; g++) {
        const delta = start - arcs[g].start;
        rotateIds(groups[g], center, delta, xy);
        start += arcs[g].width + gap;
      }
    });
  }

  function subtreeIds(n) { const out = []; walk(n, (m) => out.push(m.id)); return out; }
  return { xy, parentOf, useLengths };
}

function angularExtent(ids, [cx, cy], xy) {
  const angs = ids.map((id) => { const [x, y] = xy.get(id); return Math.atan2(y - cy, x - cx); })
    .filter((a, i) => { const [x, y] = xy.get(ids[i]); return Math.hypot(x - cx, y - cy) > 1e-12; })
    .map((a) => (a + 2 * Math.PI) % (2 * Math.PI)).sort((a, b) => a - b);
  if (!angs.length) return null;
  // smallest arc containing all angles: complement of the largest gap
  let bestGap = -1, bestIdx = 0;
  for (let i = 0; i < angs.length; i++) {
    const next = i === angs.length - 1 ? angs[0] + 2 * Math.PI : angs[i + 1];
    const g = next - angs[i];
    if (g > bestGap) { bestGap = g; bestIdx = i; }
  }
  const start = angs[(bestIdx + 1) % angs.length];
  return { start, width: 2 * Math.PI - bestGap };
}

function rotateIds(ids, [cx, cy], delta, xy) {
  const c = Math.cos(delta), s = Math.sin(delta);
  ids.forEach((id) => {
    const [x, y] = xy.get(id);
    const dx = x - cx, dy = y - cy;
    xy.set(id, [cx + dx * c - dy * s, cy + dx * s + dy * c]);
  });
}
