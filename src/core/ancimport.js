// Ancestral states made elsewhere (R, RevBayes, BEAST post-processing…), loaded as a table with one row
// per node. The first column names the node in one of three ways:
//   - an ape node number (Ntip + 1 … for internal nodes), as in rownames of ace(), fastAnc() or ancr()
//   - two tip names joined by "|" or ";" (their most recent common ancestor), or one tip name
//   - a node label from the tree file
// Rows are stored by the tips that span the node, so they stay attached after a reroot, rotation or
// ladderize, and are found again on whatever tree is drawn.
import { parseDelimited, detectType } from "./io/table.js";
import { isTip } from "./tree.js";

// ape's numbering for a tree in its file order: tips 1..N left to right, internal nodes N+1.. in preorder
export function apeNumbers(root) {
  const tips = []; const internals = [];
  (function rec(n) { if (isTip(n)) { tips.push(n); return; } internals.push(n); n.children.forEach(rec); })(root);
  const span = new Map();
  (function rec(n) {
    if (isTip(n)) { span.set(n, [n.name, n.name]); return span.get(n); }
    const a = n.children.map(rec);
    span.set(n, [a[0][0], a[a.length - 1][1]]); return span.get(n);
  })(root);
  const out = new Map();
  tips.forEach((t, i) => out.set(i + 1, [t.name]));
  internals.forEach((n, i) => { const s = span.get(n); out.set(tips.length + 1 + i, s[0] === s[1] ? [s[0]] : s); });
  return out;
}

export function parseAncTable(text, { currentTree, originalTree = null, name = "ancestral states" } = {}) {
  const t = parseDelimited(text);
  const keyCol = t.key || t.columns[0]?.name;
  const tipSet = new Set(); const labels = new Map();
  const walkNames = (root) => (function rec(n, first) {
    if (isTip(n)) { tipSet.add(n.name); return [n.name, n.name]; }
    const a = n.children.map((c) => rec(c, false));
    const pair = [a[0][0], a[a.length - 1][1]];
    if (n.name && !first) labels.set(String(n.name), pair);
    if (n.name && first) labels.set(String(n.name), pair);
    return pair;
  })(root, true);
  walkNames(currentTree);
  const ape = apeNumbers(originalTree || currentTree);
  const entries = []; const unmatched = []; let byNumber = 0;
  t.rows.forEach((r) => {
    const k = String(r[keyCol] ?? "").trim().replace(/^"|"$/g, "");
    let tips = null;
    const parts = k.split(/\s*[|;]\s*/).filter(Boolean);
    // a whole number is an ape node number (support values stored as node labels are numbers too)
    if (parts.length === 2 && parts.every((p) => tipSet.has(p))) tips = parts;
    else if (/^\d+$/.test(k) && ape.has(Number(k))) { tips = ape.get(Number(k)); byNumber++; }
    else if (labels.has(k)) tips = labels.get(k);
    else if (tipSet.has(k)) tips = [k];
    if (tips && tips.every((x) => tipSet.has(x))) entries.push({ key: k, tips, row: r });
    else unmatched.push(k);
  });
  const columns = t.columns.filter((c) => c.name !== keyCol).map((c) => ({ name: c.name, type: detectType(t.rows.map((r) => r[c.name])) }));
  // numeric columns whose values lie in [0, 1] are read as state probabilities
  const probColumns = columns.filter((c) => c.type === "continuous" && t.rows.every((r) => r[c.name] == null || (r[c.name] >= 0 && r[c.name] <= 1))).map((c) => c.name);
  return { name, keyCol, columns, probColumns, entries, unmatched, byNumber, usedOriginal: !!originalTree };
}

// node id -> row on the tree being drawn (rows whose tips are gone are skipped)
export function resolveAnc(root, anc) {
  const out = new Map();
  if (!anc?.entries?.length) return out;
  const parent = new Map(), depth = new Map(), byName = new Map();
  (function rec(n, p, d) { parent.set(n.id, p ? p.id : null); depth.set(n.id, d); if (isTip(n)) byName.set(n.name, n.id); else n.children.forEach((c) => rec(c, n, d + 1)); })(root, null, 0);
  const lca = (a, b) => {
    while (depth.get(a) > depth.get(b)) a = parent.get(a);
    while (depth.get(b) > depth.get(a)) b = parent.get(b);
    while (a !== b) { a = parent.get(a); b = parent.get(b); }
    return a;
  };
  anc.entries.forEach((e) => {
    const ids = e.tips.map((x) => byName.get(x));
    if (ids.some((x) => x == null)) return;
    out.set(ids.length === 1 ? ids[0] : lca(ids[0], ids[1]), e.row);
  });
  return out;
}
