import { parseSilhouetteSVG, silhouettePreview } from "../core/silhouette.js";
// Minimal PhyloPic API (v2) client, run from the user's browser.
// Docs: https://www.phylopic.org/articles/api-recipes  ·  every call carries the current `build`.
const API = "https://api.phylopic.org";
let buildPromise = null;

async function getJSON(url) {
  const r = await fetch(url, { headers: { Accept: "application/vnd.phylopic.v2+json" } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`PhyloPic answered ${r.status}`);
  return r.json();
}

async function build() {
  if (!buildPromise) buildPromise = getJSON(API + "/").then((j) => {
    if (!j || !j.build) throw new Error("Couldn't read PhyloPic's build number");
    return j.build;
  }).catch((e) => { buildPromise = null; throw e; });
  return buildPromise;
}

const clean = (q) => String(q || "").toLowerCase().replace(/_/g, " ").replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
const abs = (href) => (!href ? null : /^https?:/.test(href) ? href : API + href);
const smallest = (files) => (Array.isArray(files) && files.length ? files[files.length - 1] : files) || null;

function nodeName(node) {
  const n = node?.names?.[0];
  if (Array.isArray(n)) return n.map((p) => p.text).join(" ").trim();
  return node?._links?.self?.title || node?.uuid || "";
}

// Search by name. Returns { matches: [{uuid, name}], suggestions: [string] }
export async function searchTaxa(query) {
  const q = clean(query);
  if (!q) return { matches: [], suggestions: [] };
  const b = await build();
  const res = await getJSON(`${API}/nodes?build=${b}&filter_name=${encodeURIComponent(q)}&page=0&embed_items=true`);
  const items = res?._embedded?.items || [];
  if (items.length) return { matches: items.map((n) => ({ uuid: n.uuid, name: nodeName(n) || q })), suggestions: [] };
  const ac = await getJSON(`${API}/autocomplete?build=${b}&query=${encodeURIComponent(q)}`);
  return { matches: [], suggestions: (ac?.matches || []).slice(0, 12) };
}

// Images for a taxon (the node and its descendants, nearest first)
export async function imagesForTaxon(uuid, page = 0) {
  const b = await build();
  const res = await getJSON(`${API}/images?build=${b}&filter_clade=${uuid}&page=${page}&embed_items=true&embed_specificNode=true`);
  const items = res?._embedded?.items || [];
  return {
    images: items.map(describeImage),
    more: res?.totalPages ? page + 1 < res.totalPages : false,
  };
}

export function describeImage(im) {
  const L = im._links || {};
  const specific = im._embedded?.specificNode;
  return {
    uuid: im.uuid,
    name: (specific && nodeName(specific)) || L.specificNode?.title || L.generalNode?.title || "silhouette",
    attribution: im.attribution || null,
    contributor: L.contributor?.title || null,
    license: L.license?.href || null,
    thumb: abs(smallest(L.thumbnailFiles)?.href) || abs(smallest(L.rasterFiles)?.href),
    vector: abs(L.vectorFile?.href) || null,
    page: `https://www.phylopic.org/images/${im.uuid}`,
  };
}

export async function fetchVector(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Couldn't download the vector file (${r.status})`);
  return r.text();
}

// Crop the viewBox to the drawn shapes, so "Height" is the animal's height and not the file's padded canvas
export function tighten(image) {
  if (!image || image.raster || typeof document === "undefined") return image;
  try {
    const host = document.createElement("div");
    host.style.cssText = "position:absolute;left:-9999px;top:0;width:10px;height:10px;overflow:hidden";
    host.innerHTML = silhouettePreview(image, "#000", 10).replace("<svg ", "<svg overflow=\"visible\" ").replace(/(<svg[^>]*>)/, "$1<g>").replace(/<\/svg>$/, "</g></svg>");
    document.body.appendChild(host);
    const b = host.querySelector("svg > g").getBBox();
    host.remove();
    if (!(b.width > 0 && b.height > 0)) return image;
    const pad = Math.max(b.width, b.height) * 0.01;
    return { ...image, viewBox: [b.x - pad, b.y - pad, b.width + 2 * pad, b.height + 2 * pad].map((v) => +v.toFixed(3)) };
  } catch { return image; }
}

// The first PhyloPic silhouette for a name, ready to use as a layer image (null when there is none)
export async function firstSilhouette(name) {
  const r = await searchTaxa(name);
  if (!r.matches.length) return null;
  const { images } = await imagesForTaxon(r.matches[0].uuid, 0);
  const img = images.find((i) => i.vector);
  if (!img) return null;
  const parsed = parseSilhouetteSVG(await fetchVector(img.vector));
  return { ...tighten(parsed), uuid: img.uuid, name: img.name, attribution: img.attribution, contributor: img.contributor, license: img.license, page: img.page, source: "phylopic" };
}
