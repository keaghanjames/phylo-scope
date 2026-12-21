// Tree model. A tree is a plain nested object:
//   { id, name, length, children: [...], annotations: {...} | null }
// Ids are stable integers assigned at load; edits return new trees (structured clones).

export const isTip = (n) => !n.children || n.children.length === 0;

export function clone(root) { return structuredClone(root); }

export function walk(root, fn, parent = null, depth = 0) {
  fn(root, parent, depth);
  (root.children || []).forEach((c) => walk(c, fn, root, depth + 1));
}

export function postorder(root, fn, parent = null) {
  (root.children || []).forEach((c) => postorder(c, fn, root));
  fn(root, parent);
}

export function assignIds(root) {
  let max = -1;
  walk(root, (n) => { if (Number.isInteger(n.id)) max = Math.max(max, n.id); });
  walk(root, (n) => {
    if (!Number.isInteger(n.id)) n.id = ++max;
    if (!n.children) n.children = [];
    if (n.annotations === undefined) n.annotations = null;
  });
  return root;
}

export function indexTree(root) {
  const byId = new Map(); const parent = new Map(); const list = []; const tips = [];
  walk(root, (n, p) => {
    byId.set(n.id, n); parent.set(n.id, p ? p.id : null); list.push(n);
    if (isTip(n)) tips.push(n);
  });
  return { root, byId, parent, list, tips };
}

export function tipNames(root) { const out = []; walk(root, (n) => { if (isTip(n)) out.push(n.name); }); return out; }

export function countTips(n) { return isTip(n) ? 1 : n.children.reduce((s, c) => s + countTips(c), 0); }

export function hasBranchLengths(root) {
  let any = false;
  walk(root, (n, p) => { if (p && n.length != null && n.length > 0) any = true; });
  return any;
}

export function rootToTipMax(root, useLengths = true) {
  let max = 0;
  (function rec(n, d) {
    if (isTip(n)) { max = Math.max(max, d); return; }
    n.children.forEach((c) => rec(c, d + (useLengths ? (c.length || 0) : 1)));
  })(root, 0);
  return max;
}

export function isUltrametric(root, tol = 1e-6) {
  const ds = [];
  (function rec(n, d) { if (isTip(n)) ds.push(d); else n.children.forEach((c) => rec(c, d + (c.length || 0))); })(root, 0);
  const mx = Math.max(...ds), mn = Math.min(...ds);
  return mx > 0 && (mx - mn) / mx < tol;
}

export function findById(root, id) { let f = null; walk(root, (n) => { if (n.id === id) f = n; }); return f; }

export function descendantTips(node) { const out = []; walk(node, (n) => { if (isTip(n)) out.push(n); }); return out; }

export function mrca(root, ids) {
  const idx = indexTree(root);
  const paths = ids.map((id) => {
    const p = []; let cur = id;
    while (cur != null) { p.unshift(cur); cur = idx.parent.get(cur); }
    return p;
  });
  if (!paths.length) return null;
  let res = null;
  for (let i = 0; i < Math.min(...paths.map((p) => p.length)); i++) {
    if (paths.every((p) => p[i] === paths[0][i])) res = paths[0][i]; else break;
  }
  return res;
}

export function mrcaByNames(root, names) {
  const want = new Set(names); const ids = [];
  walk(root, (n) => { if (isTip(n) && want.has(n.name)) ids.push(n.id); });
  return ids.length ? mrca(root, ids) : null;
}

export function ladderize(root, rightHeavy = true) {
  const r = clone(root);
  postorder(r, (n) => {
    if (!isTip(n)) n.children.sort((a, b) => (rightHeavy ? countTips(a) - countTips(b) : countTips(b) - countTips(a)));
  });
  return r;
}

export function rotate(root, id) {
  const r = clone(root); const n = findById(r, id);
  if (n && !isTip(n)) n.children.reverse();
  return r;
}

export function extract(root, id) {
  const n = findById(root, id);
  if (!n) return root;
  const r = clone(n); r.length = null; return r;
}

export function dropTips(root, names) {
  const drop = new Set(names);
  const r = clone(root);
  function rec(n) {
    if (isTip(n)) return drop.has(n.name) ? null : n;
    n.children = n.children.map(rec).filter(Boolean);
    if (n.children.length === 0) return null;
    if (n.children.length === 1) {
      const c = n.children[0];
      if (n.length != null || c.length != null) c.length = (c.length || 0) + (n.length || 0);
      return c;
    }
    return n;
  }
  const out = rec(r) || r;
  return out;
}

// Reroot on the branch above node `id`, placing the new root at fraction `pos`
// of that branch (0 = at the node, 0.5 = midpoint).
export function reroot(root, id, pos = 0.5) {
  const r = clone(root);
  const idx = indexTree(r);
  const target = idx.byId.get(id);
  if (!target || target === r) return r;
  let maxId = Math.max(...idx.list.map((n) => n.id));
  // path from root to target
  const path = [];
  for (let cur = target.id; cur != null; cur = idx.parent.get(cur)) path.unshift(idx.byId.get(cur));
  const L = target.length || 0;
  const parent = path[path.length - 2];
  // detach target from its parent
  parent.children = parent.children.filter((c) => c !== target);
  // reverse edges along the path from parent up to old root
  for (let i = path.length - 2; i > 0; i--) {
    const child = path[i]; const up = path[i - 1];
    up.children = up.children.filter((c) => c !== child);
    child.children.push(up);
  }
  // shift lengths: each node on path (excluding target) now gets the length of its former child-on-path
  const lens = path.map((n) => n.length);
  for (let i = 0; i < path.length - 1; i++) path[i].length = lens[i + 1];
  const newRoot = { id: ++maxId, name: "", length: null, annotations: null, children: [] };
  target.length = L * pos;
  parent.length = L * (1 - pos);
  if (target.annotations || parent.annotations) {
    // support values belong to edges; keep target's on target, move parent's
  }
  newRoot.children = [target, parent];
  // old root may now have a single child -> suppress it
  const oldRoot = path[0];
  function suppress(n) {
    n.children.forEach((c, k) => {
      if (c === oldRoot && c.children.length === 1) {
        const only = c.children[0];
        only.length = (only.length || 0) + (c.length || 0);
        n.children[k] = only;
      }
    });
    n.children.forEach(suppress);
  }
  suppress(newRoot);
  return newRoot;
}

export function midpointRoot(root) {
  // find the longest tip-to-tip path, root at its midpoint
  const idx = indexTree(root);
  const adj = new Map();
  idx.list.forEach((n) => adj.set(n.id, []));
  idx.list.forEach((n) => {
    const p = idx.parent.get(n.id);
    if (p != null) { adj.get(n.id).push([p, n.length || 0]); adj.get(p).push([n.id, n.length || 0]); }
  });
  function farthest(src) {
    const dist = new Map([[src, 0]]); const prev = new Map(); const stack = [src];
    while (stack.length) {
      const u = stack.pop();
      for (const [v, w] of adj.get(u)) if (!dist.has(v)) { dist.set(v, dist.get(u) + w); prev.set(v, u); stack.push(v); }
    }
    let best = src;
    idx.tips.forEach((t) => { if (dist.get(t.id) > dist.get(best)) best = t.id; });
    return { best, dist, prev };
  }
  const a = farthest(idx.tips[0].id).best;
  const { best: b, dist, prev } = farthest(a);
  const half = dist.get(b) / 2;
  // walk from b back toward a until we pass half
  let cur = b;
  while (prev.has(cur)) {
    const p = prev.get(cur);
    if (dist.get(p) <= half) {
      // edge between p and cur contains the midpoint; figure out which is the child in the original tree
      const child = idx.parent.get(cur) === p ? cur : p;
      const edgeLen = idx.byId.get(child).length || 0;
      const distAtChild = dist.get(child);
      const pos = edgeLen ? Math.abs(distAtChild - half) / edgeLen : 0.5;
      return reroot(root, child, Math.min(1, Math.max(0, pos)));
    }
    cur = p;
  }
  return root;
}

// Collapse unresolved (zero-length) internal edges into polytomies, or resolve? (only collapse)
export function collapseShortEdges(root, tol = 1e-12) {
  const r = clone(root);
  postorder(r, (n) => {
    if (isTip(n)) return;
    const kids = [];
    n.children.forEach((c) => {
      if (!isTip(c) && (c.length || 0) <= tol) kids.push(...c.children); else kids.push(c);
    });
    n.children = kids;
  });
  return r;
}

// Support value for a node: numeric internal label, or a common annotation key.
export function supportOf(n, key = "auto") {
  if (isTip(n)) return null;
  if (key !== "auto" && key !== "label") {
    const v = n.annotations?.[key];
    return typeof v === "number" ? v : v != null && !isNaN(Number(v)) ? Number(v) : null;
  }
  if (n.name && !isNaN(Number(n.name))) return Number(n.name);
  if (key === "label") return null;
  for (const k of ["posterior", "prob", "support", "bootstrap", "B"]) {
    const v = n.annotations?.[k];
    if (v != null && !isNaN(Number(v))) return Number(v);
  }
  return null;
}

export function annotationKeys(root) {
  const keys = new Set();
  walk(root, (n) => { if (n.annotations) Object.keys(n.annotations).forEach((k) => keys.add(k)); });
  return [...keys];
}
