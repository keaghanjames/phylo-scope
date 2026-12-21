// Scene graph -> vector PDF (jsPDF), without a DOM. Text stays live text in the
// PDF standard fonts, paths stay paths; nothing is rasterised.
import { jsPDF } from "jspdf";

const num = (v, d = 0) => (v == null || v === "" || isNaN(Number(v)) ? d : Number(v));

function pdfFont(cssFamily) {
  const f = String(cssFamily || "").toLowerCase();
  if (f.includes("courier") || f.includes("mono")) return "courier";
  if (f.includes("times") || (f.includes("serif") && !f.includes("sans"))) return "times";
  return "helvetica";
}

// --- SVG path parsing (absolute + relative M L H V Q C A Z; our renderer emits absolute) ---
function tokenize(d) {
  const out = []; const re = /([MLHVQCSTAZmlhvqcstaz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g; let m;
  while ((m = re.exec(d))) out.push(m[1] || Number(m[2]));
  return out;
}

function arcToBeziers(x1, y1, rx, ry, phi, fa, fs, x2, y2) {
  // SVG arc implementation notes F.6
  const rad = (phi * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (rx === 0 || ry === 0) return [[x1, y1, x2, y2, x2, y2]];
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
  const sign = fa === fs ? -1 : 1;
  const num_ = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const co = sign * Math.sqrt(Math.max(0, num_ / (rx * rx * y1p * y1p + ry * ry * x1p * x1p)));
  const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => { const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a; };
  const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!fs && dt > 0) dt -= 2 * Math.PI; else if (fs && dt < 0) dt += 2 * Math.PI;
  const segs = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2)));
  const delta = dt / segs; const out = [];
  const k = (4 / 3) * Math.tan(delta / 4);
  let t = t1;
  for (let i = 0; i < segs; i++) {
    const c1 = Math.cos(t), s1 = Math.sin(t), c2 = Math.cos(t + delta), s2 = Math.sin(t + delta);
    const p = (x, y) => [cos * rx * x - sin * ry * y + cx, sin * rx * x + cos * ry * y + cy];
    const [ax, ay] = p(c1 - k * s1, s1 + k * c1);
    const [bx, by] = p(c2 + k * s2, s2 - k * c2);
    const [ex, ey] = p(c2, s2);
    out.push([ax, ay, bx, by, ex, ey]);
    t += delta;
  }
  return out;
}

// 2D affine matrices [a, b, c, d, e, f] as in SVG: x' = a x + c y + e, y' = b x + d y + f
const I = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
export function parseTransform(t) {
  let M = I.slice();
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\(([^)]*)\)/g; let m;
  while ((m = re.exec(t || ""))) {
    const v = m[2].split(/[\s,]+/).filter(Boolean).map(Number);
    let n = I;
    switch (m[1]) {
      case "matrix": n = v.length === 6 ? v : I; break;
      case "translate": n = [1, 0, 0, 1, v[0] || 0, v[1] || 0]; break;
      case "scale": n = [v[0], 0, 0, v[1] ?? v[0], 0, 0]; break;
      case "rotate": {
        const r = ((v[0] || 0) * Math.PI) / 180, c = Math.cos(r), s_ = Math.sin(r);
        n = [c, s_, -s_, c, 0, 0];
        if (v.length === 3) n = mul(mul([1, 0, 0, 1, v[1], v[2]], n), [1, 0, 0, 1, -v[1], -v[2]]);
        break;
      }
      case "skewX": n = [1, 0, Math.tan(((v[0] || 0) * Math.PI) / 180), 1, 0, 0]; break;
      case "skewY": n = [1, Math.tan(((v[0] || 0) * Math.PI) / 180), 0, 1, 0, 0]; break;
      default: break;
    }
    M = mul(M, n);
  }
  return M;
}

function tracePath(doc, d, M = I) {
  const tk = tokenize(d); let i = 0; let cmd = null;
  let x = 0, y = 0, sx = 0, sy = 0; let any = false;
  let lastC = null, lastQ = null; // reflected control points for S / T
  const T = (px, py) => [M[0] * px + M[2] * py + M[4], M[1] * px + M[3] * py + M[5]];
  const moveTo = (px, py) => doc.moveTo(...T(px, py));
  const lineTo = (px, py) => doc.lineTo(...T(px, py));
  const curveTo = (a, b, c, e, f, g) => doc.curveTo(...T(a, b), ...T(c, e), ...T(f, g));
  const nextNum = () => tk[i++];
  while (i < tk.length) {
    if (typeof tk[i] === "string") cmd = tk[i++];
    if (cmd == null) { i++; continue; }
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C !== "C" && C !== "S") lastC = null;
    if (C !== "Q" && C !== "T") lastQ = null;
    if (C === "Z") { doc.close(); x = sx; y = sy; continue; }
    if (typeof tk[i] !== "number") { i++; continue; }
    if (C === "M") { let nx = nextNum(), ny = nextNum(); if (rel) { nx += x; ny += y; } x = sx = nx; y = sy = ny; moveTo(x, y); any = true; cmd = rel ? "l" : "L"; continue; }
    if (C === "L") { let nx = nextNum(), ny = nextNum(); if (rel) { nx += x; ny += y; } x = nx; y = ny; lineTo(x, y); continue; }
    if (C === "H") { let nx = nextNum(); if (rel) nx += x; x = nx; lineTo(x, y); continue; }
    if (C === "V") { let ny = nextNum(); if (rel) ny += y; y = ny; lineTo(x, y); continue; }
    if (C === "Q" || C === "T") {
      let qx, qy;
      if (C === "Q") { qx = nextNum(); qy = nextNum(); if (rel) { qx += x; qy += y; } }
      else { qx = lastQ ? 2 * x - lastQ[0] : x; qy = lastQ ? 2 * y - lastQ[1] : y; }
      let nx = nextNum(), ny = nextNum(); if (rel) { nx += x; ny += y; }
      curveTo(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), nx + (2 / 3) * (qx - nx), ny + (2 / 3) * (qy - ny), nx, ny);
      lastQ = [qx, qy]; x = nx; y = ny; continue;
    }
    if (C === "C" || C === "S") {
      let a, b;
      if (C === "C") { a = nextNum(); b = nextNum(); if (rel) { a += x; b += y; } }
      else { a = lastC ? 2 * x - lastC[0] : x; b = lastC ? 2 * y - lastC[1] : y; }
      let c = nextNum(), e = nextNum(), nx = nextNum(), ny = nextNum();
      if (rel) { c += x; e += y; nx += x; ny += y; }
      curveTo(a, b, c, e, nx, ny); lastC = [c, e]; x = nx; y = ny; continue;
    }
    if (C === "A") {
      const rx = nextNum(), ry = nextNum(), rot = nextNum(), fa = nextNum(), fs = nextNum();
      let nx = nextNum(), ny = nextNum(); if (rel) { nx += x; ny += y; }
      arcToBeziers(x, y, rx, ry, rot, fa, fs, nx, ny).forEach((bz) => curveTo(...bz));
      x = nx; y = ny; continue;
    }
    i++; // unknown token
  }
  return any;
}

const shapePath = (t, a) => {
  const n = (k) => num(a[k]);
  if (t === "rect") { const x = n("x"), y = n("y"), w = n("width"), h = n("height"); return `M${x},${y}H${x + w}V${y + h}H${x}Z`; }
  if (t === "circle" || t === "ellipse") {
    const cx = n("cx"), cy = n("cy"), rx = t === "circle" ? n("r") : n("rx"), ry = t === "circle" ? n("r") : n("ry");
    return `M${cx + rx},${cy}A${rx},${ry} 0 1 1 ${cx - rx},${cy}A${rx},${ry} 0 1 1 ${cx + rx},${cy}Z`;
  }
  if (t === "polygon") { const p = String(a.points || "").trim().split(/[\s,]+/).map(Number); let d = ""; for (let k = 0; k + 1 < p.length; k += 2) d += (k ? "L" : "M") + p[k] + "," + p[k + 1]; return d + "Z"; }
  return a.d || "";
};

function parseRotate(tf) {
  const m = /rotate\(\s*(-?[\d.]+)(?:[\s,]+(-?[\d.]+)[\s,]+(-?[\d.]+))?\s*\)/.exec(tf || "");
  if (!m) return null;
  return { a: Number(m[1]), cx: num(m[2]), cy: num(m[3]) };
}

export function sceneToPDF(fig) {
  const W = fig.width, H = fig.height;
  const doc = new jsPDF({ unit: "pt", format: [W, H], orientation: W > H ? "landscape" : "portrait", compress: true });
  doc.setProperties({ title: "phyloScope figure", creator: "phyloScope 2.0" });
  const grads = new Map();
  (function collect(n) {
    if (!n) return;
    if (n.t === "linearGradient") grads.set(n.a.id, n);
    (n.c || []).forEach(collect);
  })(fig.scene);

  const gstate = (fo, so) => doc.setGState(new doc.GState({ opacity: fo, "stroke-opacity": so }));

  function paint(a, hasPath, M = I) {
    if (!hasPath) return;
    const scaleW = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])) || 1;
    const evenodd = a["fill-rule"] === "evenodd";
    const fill = a.fill && a.fill !== "none" ? a.fill : null;
    const stroke = a.stroke && a.stroke !== "none" ? a.stroke : null;
    const fo = num(a["fill-opacity"], 1) * num(a.opacity, 1), so = num(a["stroke-opacity"], 1) * num(a.opacity, 1);
    gstate(fo, so);
    if (fill) doc.setFillColor(fill);
    if (stroke) {
      doc.setDrawColor(stroke);
      doc.setLineWidth(num(a["stroke-width"], 1) * scaleW);
      doc.setLineCap(a["stroke-linecap"] || "butt");
      doc.setLineJoin(a["stroke-linejoin"] || "miter");
      const dash = a["stroke-dasharray"] ? String(a["stroke-dasharray"]).split(/[\s,]+/).map(Number) : [];
      doc.setLineDashPattern(dash, 0);
    }
    if (fill && stroke) (evenodd ? doc.fillStrokeEvenOdd() : doc.fillStroke()); else if (fill) (evenodd ? doc.fillEvenOdd() : doc.fill()); else if (stroke) doc.stroke(); else doc.discardPath();
  }

  function gradientFill(n, g) {
    // stepped approximation of a linear gradient (axis-aligned bounding box of the shape)
    const a = n.a;
    const stops = g.c.map((s) => ({ o: num(s.a.offset), c: s.a["stop-color"], op: num(s.a["stop-opacity"], 1) }));
    const lerp = (t) => {
      let k = 0; while (k < stops.length - 2 && t > stops[k + 1].o) k++;
      const s0 = stops[k], s1 = stops[k + 1] || s0; const u = s1.o === s0.o ? 0 : (t - s0.o) / (s1.o - s0.o);
      const c0 = hexToRgb(s0.c), c1 = hexToRgb(s1.c);
      return { c: c0.map((v, i) => Math.round(v + (c1[i] - v) * u)), op: s0.op + (s1.op - s0.op) * u };
    };
    if (n.t === "rect") {
      const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
      const vertical = num(g.a.y2) !== num(g.a.y1);
      const N = 48;
      for (let k = 0; k < N; k++) {
        const t = (k + 0.5) / N; const { c, op } = lerp(t);
        gstate(op, 1); doc.setFillColor(c[0], c[1], c[2]);
        if (vertical) doc.rect(x, y + (h * k) / N, w, h / N + 0.05, "F"); else doc.rect(x + (w * k) / N, y, w / N + 0.05, h, "F");
      }
      return;
    }
    // other shapes: flat fill at the mean colour/opacity
    const { c, op } = lerp(0.35);
    if (n.t === "path" && tracePath(doc, a.d)) { gstate(op, 1); doc.setFillColor(c[0], c[1], c[2]); doc.fill(); }
  }

  function draw(n, M = I, inherit = {}) {
    if (!n) return;
    const a = n.a || {};
    const M2 = a.transform && n.t !== "text" ? mul(M, parseTransform(a.transform)) : M;
    const inh = { ...inherit, ...(a.opacity != null && n.t === "g" ? { opacity: num(inherit.opacity, 1) * num(a.opacity, 1) } : {}), ...(a["fill-rule"] && n.t === "g" ? { "fill-rule": a["fill-rule"] } : {}) };
    const withInh = (x) => ({ "fill-rule": inh["fill-rule"], ...x, opacity: num(inh.opacity, 1) * num(x.opacity, 1) });
    switch (n.t) {
      case "g": case "svg": (n.c || []).forEach((c) => draw(c, M2, inh)); return;
      case "defs": case "linearGradient": case "stop": case "title": case "desc": return;
      case "path": case "polygon": case "ellipse": {
        const gm = /url\(#(.+)\)/.exec(a.fill || "");
        if (gm && grads.has(gm[1])) { gradientFill(n, grads.get(gm[1])); return; }
        paint(withInh(a), tracePath(doc, shapePath(n.t, a), M2), M2); return;
      }
      case "rect": {
        const gm = /url\(#(.+)\)/.exec(a.fill || "");
        if (gm && grads.has(gm[1])) { gradientFill(n, grads.get(gm[1])); return; }
        paint(withInh(a), tracePath(doc, shapePath("rect", a), M2), M2); return;
      }
      case "circle": {
        const cx = num(a.cx), cy = num(a.cy), r = num(a.r), k = 0.5522847498 * r;
        if (M2 !== I) { paint(withInh(a), tracePath(doc, shapePath("circle", a), M2), M2); return; }
        doc.moveTo(cx + r, cy);
        doc.curveTo(cx + r, cy + k, cx + k, cy + r, cx, cy + r);
        doc.curveTo(cx - k, cy + r, cx - r, cy + k, cx - r, cy);
        doc.curveTo(cx - r, cy - k, cx - k, cy - r, cx, cy - r);
        doc.curveTo(cx + k, cy - r, cx + r, cy - k, cx + r, cy);
        doc.close();
        paint(withInh(a), true); return;
      }
      case "line": {
        paint(withInh({ ...a, fill: "none" }), tracePath(doc, `M${num(a.x1)},${num(a.y1)}L${num(a.x2)},${num(a.y2)}`, M2), M2); return;
      }
      case "image": {
        // raster silhouettes the user uploaded (PNG/JPEG data URLs only)
        const href = a.href || a["xlink:href"] || "";
        const mm = /^data:image\/(png|jpeg);base64,/.exec(href);
        if (!mm) return;
        const w = num(a.width), h = num(a.height), x = num(a.x), y = num(a.y);
        const [x0, y0] = [M2[0] * x + M2[2] * y + M2[4], M2[1] * x + M2[3] * y + M2[5]];
        const sxx = Math.hypot(M2[0], M2[1]), syy = Math.hypot(M2[2], M2[3]);
        const ang = (Math.atan2(M2[1], M2[0]) * 180) / Math.PI;
        try { doc.addImage(href, mm[1].toUpperCase(), x0, y0, w * sxx, h * syy, undefined, "FAST", -ang); } catch { /* unsupported image */ }
        return;
      }
      case "text": {
        const size = num(a["font-size"], 7);
        const style = a["font-weight"] === "bold" ? (a["font-style"] === "italic" ? "bolditalic" : "bold") : a["font-style"] === "italic" ? "italic" : "normal";
        doc.setFont(pdfFont(a["font-family"]), style);
        doc.setFontSize(size);
        gstate(num(a["fill-opacity"], 1), 1);
        doc.setTextColor(a.fill && a.fill !== "none" ? a.fill : "#000000");
        let x = num(a.x), y = num(a.y), deg = 0;
        const rot = parseRotate(a.transform);
        if (rot) {
          const t = (rot.a * Math.PI) / 180;
          const dx = x - rot.cx, dy = y - rot.cy;
          x = rot.cx + dx * Math.cos(t) - dy * Math.sin(t);
          y = rot.cy + dx * Math.sin(t) + dy * Math.cos(t);
          deg = rot.a;
        }
        const str = pdfText(n.text);
        // jsPDF's own alignment ignores rotation, so anchor the text ourselves
        const anchor = a["text-anchor"] || "start";
        if (anchor !== "start") {
          const w = doc.getTextWidth(str) * (anchor === "end" ? 1 : 0.5);
          const t = (deg * Math.PI) / 180;
          x -= w * Math.cos(t); y -= w * Math.sin(t);
        }
        doc.text(str, x, y, { angle: -deg, baseline: "alphabetic" });
        return;
      }
      default: (n.c || []).forEach((c) => draw(c, M2, inh));
    }
  }
  draw(fig.scene);
  return doc;
}

// The PDF standard fonts use WinAnsi encoding; map the few symbols we emit that it lacks.
export function pdfText(t) {
  return String(t ?? "").replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/−/g, "-").replace(/×/g, "x").replace(/[^\u0020-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u2020\u2021\u2030\u20AC]/g, "?");
}

function hexToRgb(h) {
  const s = String(h).replace("#", "");
  const v = s.length === 3 ? s.split("").map((c) => c + c).join("") : s;
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}
