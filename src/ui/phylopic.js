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
