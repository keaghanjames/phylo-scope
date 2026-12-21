// Ancestral state reconstruction in the browser.
//  - discreteASR: Mk model (equal rates), ML rate, marginal state probabilities at every node
//  - continuousASR: ML ancestral states under Brownian motion (equivalent to phytools::fastAnc estimates)
import { isTip } from "./tree.js";

function branchLen(n, useLengths) {
  if (!useLengths) return 1;
  return n.length == null ? 0 : Math.max(0, n.length);
}

// ---------- discrete ----------
export function discreteASR(root, tipStates, opts = {}) {
  // tipStates: Map tipName -> state (string) or null/undefined for unknown
  const useLengths = opts.useLengths !== false;
  const states = opts.levels || [...new Set([...tipStates.values()].filter((v) => v != null).map(String))].sort();
  const K = states.length;
  if (K < 2) return null;
  const sIdx = new Map(states.map((s, i) => [s, i]));

  const height = treeHeight(root, useLengths) || 1;

  function P(t, q) {
    const e = Math.exp(-K * q * t);
    const same = 1 / K + ((K - 1) / K) * e;
    const diff = 1 / K - (1 / K) * e;
    return { same, diff };
  }

  // tip vectors
  const tipVec = (n) => {
    const v = new Float64Array(K);
    const st = tipStates.get(n.name);
    if (st == null || !sIdx.has(String(st))) v.fill(1); else v[sIdx.get(String(st))] = 1;
    return v;
  };

  function down(q) {
    const L = new Map(); let logScale = 0;
    (function rec(n) {
      if (isTip(n)) { L.set(n.id, tipVec(n)); return; }
      const v = new Float64Array(K).fill(1);
      n.children.forEach((c) => {
        rec(c);
        const lc = L.get(c.id); const { same, diff } = P(branchLen(c, useLengths), q);
        const sum = lc.reduce((a, b) => a + b, 0);
        for (let s = 0; s < K; s++) v[s] *= same * lc[s] + diff * (sum - lc[s]);
      });
      const m = Math.max(...v);
      if (m > 0) { for (let s = 0; s < K; s++) v[s] /= m; logScale += Math.log(m); }
      L.set(n.id, v);
    })(root);
    const r = L.get(root.id);
    const lik = r.reduce((a, b) => a + b, 0) / K;
    return { L, logLik: Math.log(lik) + logScale };
  }

  // golden-section search on log(q)
  let a = Math.log(1e-4 / height), b = Math.log(50 / height);
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a), d = a + g * (b - a);
  let fc = -down(Math.exp(c)).logLik, fd = -down(Math.exp(d)).logLik;
  for (let it = 0; it < 60; it++) {
    if (fc < fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = -down(Math.exp(c)).logLik; }
    else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = -down(Math.exp(d)).logLik; }
  }
  const q = opts.rate ?? Math.exp((a + b) / 2);
  const { L, logLik } = down(q);

  // up pass: marginal probabilities
  const marg = new Map();
  const prior = new Float64Array(K).fill(1 / K);
  (function up(n, outside) {
    // outside: message from above into n (probability over n's states, unnormalised)
    const ln = L.get(n.id);
    const m = new Float64Array(K);
    for (let s = 0; s < K; s++) m[s] = outside[s] * ln[s];
    normalise(m);
    marg.set(n.id, m);
    if (isTip(n)) return;
    const contrib = n.children.map((c) => {
      const lc = L.get(c.id); const { same, diff } = P(branchLen(c, useLengths), q);
      const sum = lc.reduce((x, y) => x + y, 0);
      const v = new Float64Array(K);
      for (let s = 0; s < K; s++) v[s] = same * lc[s] + diff * (sum - lc[s]);
      return v;
    });
    n.children.forEach((c, ci) => {
      const ex = new Float64Array(K);
      for (let s = 0; s < K; s++) {
        let p = outside[s];
        contrib.forEach((v, j) => { if (j !== ci) p *= v[s]; });
        ex[s] = p;
      }
      normalise(ex);
      const { same, diff } = P(branchLen(c, useLengths), q);
      const sum = ex.reduce((x, y) => x + y, 0);
      const msg = new Float64Array(K);
      for (let s = 0; s < K; s++) msg[s] = same * ex[s] + diff * (sum - ex[s]);
      up(c, msg);
    });
  })(root, prior);

  return { type: "discrete", states, rate: q, logLik, probs: marg };
}

function normalise(v) {
  const s = v.reduce((a, b) => a + b, 0);
  if (s > 0) for (let i = 0; i < v.length; i++) v[i] /= s;
}

function treeHeight(root, useLengths) {
  let mx = 0;
  (function rec(n, d) { if (isTip(n)) mx = Math.max(mx, d); else n.children.forEach((c) => rec(c, d + branchLen(c, useLengths))); })(root, 0);
  return mx;
}

// ---------- continuous (Brownian motion) ----------
export function continuousASR(root, tipValues, opts = {}) {
  const useLengths = opts.useLengths !== false;
  const EPS = 1e-12;
  const down = new Map(); // id -> {m, v}
  let picSS = 0, picN = 0; // phylogenetic independent contrasts, for the Brownian rate
  (function rec(n) {
    if (isTip(n)) {
      const x = tipValues.get(n.name);
      down.set(n.id, x == null || isNaN(x) ? { m: NaN, v: Infinity } : { m: Number(x), v: 0 });
      return;
    }
    let sw = 0, swm = 0;
    let acc = null; // children combined one at a time, each step giving one contrast
    n.children.forEach((c) => {
      rec(c);
      const dc = down.get(c.id);
      const vc = dc.v + branchLen(c, useLengths);
      const w = 1 / Math.max(EPS, vc);
      if (isFinite(dc.v)) {
        sw += w; swm += w * dc.m;
        if (acc) { const vv = Math.max(EPS, acc.v + vc); picSS += (acc.m - dc.m) ** 2 / vv; picN++; acc = { m: (acc.m / acc.v + dc.m / vc) / (1 / acc.v + 1 / vc), v: 1 / (1 / Math.max(EPS, acc.v) + 1 / Math.max(EPS, vc)) }; }
        else acc = { m: dc.m, v: Math.max(EPS, vc) };
      }
    });
    down.set(n.id, sw > 0 ? { m: swm / sw, v: 1 / sw } : { m: NaN, v: Infinity });
  })(root);
  const sigma2 = picN > 0 ? picSS / picN : NaN;
  const vars = new Map(); // conditional variance of each node's state, in units of the Brownian rate

  const est = new Map();
  (function up(n, outside) {
    // outside: {m, v} estimate at n from everything outside n's subtree (v=Infinity if none)
    const d = down.get(n.id);
    const parts = [d, outside].filter((p) => isFinite(p.v));
    if (!parts.length) est.set(n.id, NaN);
    else {
      let sw = 0, swm = 0;
      parts.forEach((p) => { const w = 1 / Math.max(EPS, p.v); sw += w; swm += w * p.m; });
      est.set(n.id, isTip(n) && isFinite(d.v) ? d.m : swm / sw);
      vars.set(n.id, isTip(n) && isFinite(d.v) ? 0 : 1 / sw);
    }
    if (isTip(n)) return;
    n.children.forEach((c, ci) => {
      let sw = 0, swm = 0;
      const add = (m, v) => { if (isFinite(v)) { const w = 1 / Math.max(EPS, v); sw += w; swm += w * m; } };
      add(outside.m, outside.v);
      n.children.forEach((o, oi) => { if (oi !== ci) { const dd = down.get(o.id); add(dd.m, dd.v + branchLen(o, useLengths)); } });
      const atN = sw > 0 ? { m: swm / sw, v: 1 / sw } : { m: NaN, v: Infinity };
      up(c, { m: atN.m, v: atN.v + branchLen(c, useLengths) });
    });
  })(root, { m: NaN, v: Infinity });

  let min = Infinity, max = -Infinity;
  est.forEach((v) => { if (isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v); } });
  // 95% intervals as in phytools::fastAnc(CI = TRUE): estimate ± 1.96 sqrt(sigma² × conditional variance)
  const ci = new Map();
  if (isFinite(sigma2)) est.forEach((v, id) => { const vv = vars.get(id); if (isFinite(v) && isFinite(vv)) { const h = 1.96 * Math.sqrt(sigma2 * vv); ci.set(id, [v - h, v + h]); } });
  return { type: "continuous", values: est, min, max, sigma2, ci };
}
