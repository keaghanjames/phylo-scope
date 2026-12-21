// Silhouettes: turn an SVG file (PhyloPic vector file or the user's own) into a small, safe set of
// shapes we can redraw in our own colour, and describe licences for the figure credits.
// No DOM needed, so it runs in node tests as well as the browser.

const SHAPES = new Set(["path", "polygon", "polyline", "rect", "circle", "ellipse"]);
const SKIP_CONTENT = new Set(["defs", "style", "script", "metadata", "title", "desc", "clippath", "mask", "pattern", "symbol", "foreignobject", "lineargradient", "radialgradient", "filter", "marker"]);
const KEEP_ATTRS = {
  path: ["d", "transform", "fill-rule"],
  polygon: ["points", "transform", "fill-rule"],
  polyline: ["points", "transform", "fill-rule"],
  rect: ["x", "y", "width", "height", "rx", "ry", "transform"],
  circle: ["cx", "cy", "r", "transform"],
  ellipse: ["cx", "cy", "rx", "ry", "transform"],
  g: ["transform", "fill-rule"],
};

function parseAttrs(s) {
  const out = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(s))) out[m[1].toLowerCase()] = m[3] ?? m[4] ?? "";
  if (out.style) {
    out.style.split(";").forEach((kv) => {
      const [k, v] = kv.split(":").map((x) => x && x.trim());
      if (k && v && !(k in out)) out[k.toLowerCase()] = v;
    });
  }
  return out;
}

const isWhite = (c) => /^(#fff(fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))$/i.test(String(c || "").trim());
const isNone = (c) => /^(none|transparent)$/i.test(String(c || "").trim());
const safeTransform = (t) => (t && /^[\s\d.,eE+-]*(?:(matrix|translate|scale|rotate|skewX|skewY)\([\d\s.,eE+-]*\)[\s,]*)+$/.test(t) ? t.trim() : null);

// Returns { viewBox: [x, y, w, h], shapes: tree of { t, a, c } } or throws
export function parseSilhouetteSVG(text) {
  const src = String(text);
  if (!/<svg[\s>]/i.test(src)) throw new Error("That file isn't an SVG");
  const tagRe = /<(\/?)([A-Za-z][\w:-]*)([^>]*?)(\/?)>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>/g;
  const root = { t: "g", a: {}, c: [] };
  const stack = [root];
  let svgAttrs = null; let skipDepth = 0; let m;
  while ((m = tagRe.exec(src))) {
    if (!m[2]) continue; // comment, CDATA, PI, doctype
    const closing = m[1] === "/"; const name = m[2].toLowerCase().replace(/^svg:/, ""); const selfClose = m[4] === "/";
    if (skipDepth) {
      if (SKIP_CONTENT.has(name)) { if (closing) skipDepth--; else if (!selfClose) skipDepth++; }
      continue;
    }
    if (closing) {
      if ((name === "g" || name === "a" || name === "svg") && stack.length > 1) stack.pop();
      continue;
    }
    if (SKIP_CONTENT.has(name)) { if (!selfClose) skipDepth = 1; continue; }
    const attrs = parseAttrs(m[3]);
    if (name === "svg") {
      if (!svgAttrs) svgAttrs = attrs;
      else if (!selfClose) stack.push(pushGroup(stack, {})); // nested svg: treat as group
      continue;
    }
    if (name === "g" || name === "a") {
      if (isNone(attrs.fill) && !attrs.stroke) { /* invisible group: still keep children */ }
      if (!selfClose) stack.push(pushGroup(stack, attrs));
      continue;
    }
    if (!SHAPES.has(name)) continue;
    if (isNone(attrs.fill) || attrs.visibility === "hidden" || attrs.display === "none") continue;
    const a = {};
    for (const k of KEEP_ATTRS[name]) if (attrs[k] != null && attrs[k] !== "") a[k] = attrs[k];
    if (a.transform) { const t = safeTransform(a.transform); if (t) a.transform = t; else delete a.transform; }
    if (name === "path" && (!a.d || /[^MLHVCSQTAZmlhvcsqtaz\d\s.,eE+-]/.test(a.d))) continue;
    if ((name === "polygon" || name === "polyline") && (!a.points || /[^\d\s.,eE+-]/.test(a.points))) continue;
    if (isWhite(attrs.fill)) a["data-white"] = "1";
    if (String(attrs["fill-opacity"] || "1") === "0") continue;
    stack[stack.length - 1].c.push({ t: name === "polyline" ? "polygon" : name, a, c: null });
  }
  if (!svgAttrs) throw new Error("That file isn't an SVG");
  let vb = (svgAttrs.viewbox || "").split(/[\s,]+/).map(Number).filter((x) => !isNaN(x));
  if (vb.length !== 4 || vb[2] <= 0 || vb[3] <= 0) {
    const w = parseFloat(svgAttrs.width), h = parseFloat(svgAttrs.height);
    if (!(w > 0 && h > 0)) throw new Error("The SVG has no size (viewBox, width or height)");
    vb = [0, 0, w, h];
  }
  const count = countShapes(root);
  if (!count) throw new Error("No filled shapes found in that SVG");
  return { viewBox: vb, shapes: root.c, count };
}

function pushGroup(stack, attrs) {
  const a = {};
  const t = safeTransform(attrs.transform); if (t) a.transform = t;
  if (attrs["fill-rule"]) a["fill-rule"] = attrs["fill-rule"];
  const g = { t: "g", a, c: [] };
  stack[stack.length - 1].c.push(g);
  return g;
}

function countShapes(n) { return (n.c || []).reduce((s, c) => s + (c.t === "g" ? countShapes(c) : 1), 0); }

// Creative Commons licence URL -> short description
export function describeLicense(url) {
  const u = String(url || "").toLowerCase();
  const ver = (u.match(/\/(\d\.\d)\/?/) || [])[1] || "";
  if (!u) return { short: "unknown licence", needsCredit: true, nonCommercial: false, shareAlike: false, url: "" };
  if (u.includes("publicdomain/zero")) return { short: "CC0 " + (ver || "1.0"), needsCredit: false, nonCommercial: false, shareAlike: false, url };
  if (u.includes("publicdomain/mark")) return { short: "Public Domain Mark", needsCredit: false, nonCommercial: false, shareAlike: false, url };
  const m = u.match(/licenses\/([a-z-]+)\//);
  const code = m ? m[1] : "";
  const parts = code.split("-");
  return {
    short: code ? "CC " + parts.map((p) => p.toUpperCase()).join("-") + (ver ? " " + ver : "") : "unknown licence",
    needsCredit: true, nonCommercial: parts.includes("nc"), shareAlike: parts.includes("sa"), url,
  };
}

// Credits text for every silhouette used in the figure
export function silhouetteCredits(layers) {
  const seen = new Map();
  layers.filter((l) => l.type === "silhouette" && l.image).forEach((l) => {
    const im = l.image; const key = im.uuid || im.name + "|" + (im.attribution || "");
    if (!seen.has(key)) seen.set(key, im);
  });
  const items = [...seen.values()].map((im) => {
    const lic = describeLicense(im.license);
    const who = im.attribution || im.contributor || (im.source === "upload" ? "your own file" : "unknown creator");
    let line;
    if (im.source === "upload") line = `${im.name}: ${who}`;
    else line = `${im.name}: ${who}, ${lic.needsCredit ? lic.short : lic.short + " (no credit required)"}`;
    return { ...im, lic, line };
  });
  const credited = items.filter((i) => i.source === "phylopic");
  const sentence = credited.length
    ? "Silhouettes from PhyloPic (www.phylopic.org): " + credited.map((i) => `${i.name}, ${i.attribution || i.contributor || "unknown creator"} (${i.lic.short})`).join("; ") + "."
    : "";
  return { items, sentence, nonCommercial: items.filter((i) => i.lic.nonCommercial), shareAlike: items.filter((i) => i.lic.shareAlike) };
}

// Inline SVG markup for a small preview of a silhouette (shapes are already sanitised)
export function silhouettePreview(image, fill = "#000000", size = 48) {
  if (!image) return "";
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const rec = (n) => {
    const attrs = Object.entries(n.a || {}).filter(([k]) => k !== "data-white").map(([k, v]) => ` ${k}="${esc(v)}"`).join("");
    if (n.t === "g") return `<g${attrs}>${(n.c || []).map(rec).join("")}</g>`;
    const f = n.a?.["data-white"] ? "#FFFFFF" : fill;
    return `<${n.t}${attrs} fill="${esc(f)}"/>`;
  };
  const [x, y, w, h] = image.viewBox;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${x} ${y} ${w} ${h}" preserveAspectRatio="xMidYMid meet">${image.shapes.map(rec).join("")}</svg>`;
}

// A raster image (PNG/JPEG data URL) wrapped as a silhouette; it stays a raster in exports
export function rasterSilhouette(dataUrl, width, height, name) {
  return { viewBox: [0, 0, width, height], shapes: [{ t: "image", a: { href: dataUrl, x: 0, y: 0, width, height, preserveAspectRatio: "none" }, c: null }], raster: true, name, source: "upload" };
}
