import { useState } from "react";
import { parseSilhouetteSVG, silhouettePreview, describeLicense, rasterSilhouette } from "../core/silhouette.js";
import { searchTaxa, imagesForTaxon, fetchVector } from "./phylopic.js";

// Crop the viewBox to the drawn shapes, so "Height" is the animal's height and not the file's padded canvas
function tighten(image) {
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

export default function SilhouettePicker({ layer, onChange, hint }) {
  const [query, setQuery] = useState(layer.search || hint || "");
  const [state, setState] = useState({ busy: false, error: null, matches: [], suggestions: [], images: null, taxon: null, page: 0, more: false });
  const im = layer.image;
  const lic = im ? describeLicense(im.license) : null;

  async function run(q) {
    setState((s) => ({ ...s, busy: true, error: null, images: null, matches: [], suggestions: [] }));
    try {
      const r = await searchTaxa(q);
      if (r.matches.length) {
        setState((s) => ({ ...s, busy: false, matches: r.matches }));
        await openTaxon(r.matches[0], 0);
      } else setState((s) => ({ ...s, busy: false, suggestions: r.suggestions, error: r.suggestions.length ? null : `PhyloPic has nothing for “${q}”.` }));
    } catch (e) { setState((s) => ({ ...s, busy: false, error: friendly(e) })); }
  }
  async function openTaxon(t, page) {
    setState((s) => ({ ...s, busy: true, error: null, taxon: t }));
    try {
      const r = await imagesForTaxon(t.uuid, page);
      setState((s) => ({ ...s, busy: false, images: page ? [...(s.images || []), ...r.images] : r.images, page, more: r.more, error: r.images.length ? null : `No silhouettes for ${t.name} yet.` }));
    } catch (e) { setState((s) => ({ ...s, busy: false, error: friendly(e) })); }
  }
  async function choose(img) {
    if (!img.vector) { setState((s) => ({ ...s, error: "That image has no vector file." })); return; }
    setState((s) => ({ ...s, busy: true, error: null }));
    try {
      const parsed = parseSilhouetteSVG(await fetchVector(img.vector));
      onChange({ image: { ...tighten(parsed), uuid: img.uuid, name: img.name, attribution: img.attribution, contributor: img.contributor, license: img.license, page: img.page, source: "phylopic" }, search: query });
      setState((s) => ({ ...s, busy: false }));
    } catch (e) {
      setState((s) => ({ ...s, busy: false, error: `${friendly(e)} You can download the SVG from its PhyloPic page and use “Upload your own”.`, failedPage: img.page }));
    }
  }
  function upload() {
    const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".svg,image/svg+xml,.png,.jpg,.jpeg";
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      const name = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ");
      try {
        if (/svg/i.test(f.type) || /\.svg$/i.test(f.name)) {
          const parsed = parseSilhouetteSVG(await f.text());
          onChange({ image: { ...tighten(parsed), name, source: "upload", attribution: null, license: null } });
        } else {
          const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
          const dims = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res([i.naturalWidth, i.naturalHeight]); i.onerror = rej; i.src = url; });
          onChange({ image: rasterSilhouette(url, dims[0], dims[1], name) });
        }
        setState((s) => ({ ...s, error: null }));
      } catch (e) { setState((s) => ({ ...s, error: "Couldn't use that file: " + e.message })); }
    };
    inp.click();
  }

  return (
    <div className="ps-sil">
      {im ? (
        <div className="ps-sil-current">
          <span className="ps-sil-thumb" dangerouslySetInnerHTML={{ __html: im.raster ? `<img src="${im.shapes[0].a.href}" alt="" />` : silhouettePreview(im, layer.fill || "#000000", 52) }} />
          <span className="ps-sil-meta">
            <b>{im.name}</b>
            {im.source === "phylopic"
              ? <span className="ps-dim">{im.attribution || im.contributor || "unknown creator"} · {lic.short}{lic.needsCredit ? "" : " · no credit needed"}</span>
              : <span className="ps-dim">your file{im.raster ? " · raster image, not vector" : ""}</span>}
            {lic?.nonCommercial && <span className="ps-warn">Non-commercial licence: most journals count as commercial use.</span>}
            {im.page && <a href={im.page} target="_blank" rel="noreferrer">PhyloPic page</a>}
          </span>
        </div>
      ) : <p className="ps-note">Pick a silhouette from PhyloPic or upload your own.</p>}

      <div className="ps-sil-search">
        <input className="ps-input" value={query} placeholder="Taxon, e.g. Antechinus" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") run(query); }} />
        <button type="button" className="ps-btn" disabled={!query.trim() || state.busy} onClick={() => run(query)}>Search PhyloPic</button>
      </div>
      <button type="button" className="ps-mini" onClick={upload}>Upload your own (SVG, or PNG)</button>
      {state.busy && <p className="ps-dim">Searching…</p>}
      {state.error && <p className="ps-warn">{state.error} {state.failedPage && <a href={state.failedPage} target="_blank" rel="noreferrer">Open page</a>}</p>}
      {state.suggestions.length > 0 && (
        <div className="ps-chips"><span className="ps-dim">Did you mean:</span>{state.suggestions.map((s) => <button type="button" key={s} className="ps-mini" onClick={() => { setQuery(s); run(s); }}>{s}</button>)}</div>
      )}
      {state.matches.length > 1 && (
        <div className="ps-chips"><span className="ps-dim">Taxon:</span>{state.matches.slice(0, 8).map((t) => <button type="button" key={t.uuid} className={"ps-mini" + (state.taxon?.uuid === t.uuid ? " on" : "")} onClick={() => openTaxon(t, 0)}>{t.name}</button>)}</div>
      )}
      {state.images && (
        <>
          <div className="ps-sil-grid">
            {state.images.map((img) => {
              const l = describeLicense(img.license);
              return (
                <button type="button" key={img.uuid} className={"ps-sil-item" + (im?.uuid === img.uuid ? " on" : "")} title={`${img.name} · ${img.attribution || img.contributor || "unknown"} · ${l.short}`} onClick={() => choose(img)}>
                  {img.thumb ? <img src={img.thumb} alt={img.name} loading="lazy" /> : <span>{img.name}</span>}
                  <span className={"ps-sil-lic" + (l.nonCommercial ? " nc" : !l.needsCredit ? " pd" : "")}>{l.nonCommercial ? "NC" : l.needsCredit ? "BY" : "PD"}</span>
                </button>
              );
            })}
          </div>
          {state.more && <button type="button" className="ps-mini" onClick={() => openTaxon(state.taxon, state.page + 1)}>More</button>}
          <p className="ps-dim">PD = no credit needed · BY = credit the creator · NC = non-commercial only</p>
        </>
      )}
    </div>
  );
}

function friendly(e) {
  const m = String(e?.message || e);
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Couldn't reach PhyloPic (check your connection).";
  return m;
}
