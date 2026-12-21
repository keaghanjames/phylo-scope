// Tree statistics carried over from phyloScope 1: phylogenetic diversity of a selection,
// node heights, root paths and lineages through time.
import { walk, isTip, indexTree, mrca, findById } from "./tree.js";

const len = (n) => (n.length == null || isNaN(n.length) ? 0 : Number(n.length));

// Edges (named by their child node) on the paths joining the selected nodes to their MRCA
export function connectingEdges(root, ids) {
  const idx = indexTree(root);
  const list = [...ids].filter((id) => idx.byId.has(id));
  if (list.length === 0) return new Set();
  const m = list.length === 1 ? list[0] : mrca(root, list);
  const out = new Set();
  list.forEach((id) => { let cur = id; while (cur != null && cur !== m) { out.add(cur); cur = idx.parent.get(cur); } });
  return out;
}

// Phylogenetic diversity (Faith's PD) of a set of nodes: total length of the branches joining them
export function selectionPD(root, ids) {
  const idx = indexTree(root);
  let s = 0; connectingEdges(root, ids).forEach((id) => { s += len(idx.byId.get(id)); });
  return s;
}

// Length of the path from the root to a node
export function rootPath(root, id) {
  const idx = indexTree(root);
  let s = 0; let cur = id;
  while (cur != null && cur !== root.id) { s += len(idx.byId.get(cur)); cur = idx.parent.get(cur); }
  return s;
}

// Height of a node above its deepest descendant tip
export function nodeHeight(node) {
  if (isTip(node)) return 0;
  return Math.max(...node.children.map((c) => len(c) + nodeHeight(c)));
}

// Total branch length inside a clade (its stem excluded)
export function cladePD(node) {
  let s = 0; walk(node, (n) => { if (n !== node) s += len(n); });
  return s;
}

export function hasLengths(root) { let any = false; walk(root, (n) => { if (n !== root && n.length != null && n.length > 0) any = true; }); return any; }

// Lineages through time: steps [{t, n}] with t measured from the root
export function lttPoints(root) {
  const events = [];
  (function rec(n, d) {
    if (!isTip(n)) { events.push({ t: d, delta: n.children.length - 1 }); n.children.forEach((c) => rec(c, d + len(c))); }
  })(root, 0);
  let maxD = 0; (function rec(n, d) { if (isTip(n)) maxD = Math.max(maxD, d); else n.children.forEach((c) => rec(c, d + len(c))); })(root, 0);
  events.sort((a, b) => a.t - b.t);
  const pts = [{ t: 0, n: 1 }]; let k = 1;
  events.forEach((e) => { pts.push({ t: e.t, n: k }); k += e.delta; pts.push({ t: e.t, n: k }); });
  pts.push({ t: maxD, n: k });
  return { pts, depth: maxD };
}

// The selected nodes' MRCA, or null
export function selectionMRCA(root, ids) {
  const list = [...ids];
  if (!list.length) return null;
  return list.length === 1 ? list[0] : mrca(root, list);
}

export function nodeName(root, id) { const n = findById(root, id); return n ? n.name || null : null; }

// A copy of the tree with each node's note written as a [&note=...] annotation
export function withNotes(tree, notes) {
  const t = structuredClone(tree);
  walk(t, (n) => { const note = notes?.[n.id]; if (note?.text) n.annotations = { ...(n.annotations || {}), note: note.text.replace(/["\]]/g, "'") }; });
  return t;
}

// Groups named by a data column (e.g. order or genus): the MRCA of each group's tips and whether
// the group is monophyletic. `rowOf` maps a tip name to its data row.
export function groupsByColumn(root, rowOf, col) {
  const byVal = new Map();
  walk(root, (n) => {
    if (!isTip(n)) return;
    const v = rowOf.get(n.name)?.[col];
    if (v == null || v === "") return;
    if (!byVal.has(String(v))) byVal.set(String(v), []);
    byVal.get(String(v)).push(n);
  });
  const out = [];
  byVal.forEach((tips, value) => {
    const id = tips.length === 1 ? tips[0].id : mrca(root, tips.map((t) => t.id));
    const node = findById(root, id);
    let inside = 0; walk(node, (n) => { if (isTip(n)) inside++; });
    out.push({ value, n: tips.length, mrcaId: id, intruders: inside - tips.length, mono: inside === tips.length });
  });
  return out.sort((a, b) => b.n - a.n || a.value.localeCompare(b.value));
}
