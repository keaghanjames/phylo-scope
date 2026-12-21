// Features carried over from phyloScope 1: multi-selection with phylogenetic diversity, search,
// node notes, lineages through time, the Newick source, the data table editor, citation,
// feedback and what's new.
import { useMemo, useState } from "react";
import * as d3 from "d3";
import { walk, isTip, findById, descendantTips } from "../core/tree.js";
import { toNewick } from "../core/io/newick.js";
import { silhouetteCredits } from "../core/silhouette.js";
import { selectionPD, rootPath, selectionMRCA, lttPoints, hasLengths, withNotes, groupsByColumn } from "../core/treestats.js";
import { X } from "lucide-react";

const f = (v, d = 3) => (v == null || !isFinite(v) ? "–" : (+v.toFixed(d)).toLocaleString());
const NOTE_COLORS = ["#D97706", "#16A34A", "#2563EB", "#DB2777", "#7C3AED"];
const NOTE_FILLS = ["#FEF9C3", "#DCFCE7", "#DBEAFE", "#FCE7F3", "#EDE9FE"];

// ------------------------------------------------------------ multi-selection (⌘/Ctrl+click)
export function MultiPanel({ tree, multi, setMulti, setSelected, treeEdit, onClose }) {
  const ids = [...multi];
  const nodes = ids.map((id) => findById(tree, id)).filter(Boolean);
  const lengths = hasLengths(tree);
  const pd = lengths ? selectionPD(tree, ids) : null;
  const m = selectionMRCA(tree, ids);
  const mNode = m != null ? findById(tree, m) : null;
  const tipNames = [...new Set(nodes.flatMap((n) => descendantTips(n).map((t) => t.name)))];
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="ps-node ps-multi">
      <h3>{ids.length} selected</h3>
      <p className="ps-node-desc">A group built with ⌘/Ctrl+click. ⇧+click selects the clade that joins them.</p>
      <ul className="ps-multi-list">
        {nodes.map((n) => (
          <li key={n.id}><span>{n.name ? n.name.replace(/_/g, " ") : `clade of ${descendantTips(n).length}`}</span>
            <button type="button" className="ps-x" title="Remove from selection" onClick={() => { const s = new Set(multi); s.delete(n.id); setMulti(s); }}><X className="ps-ico" /></button></li>
        ))}
      </ul>
      {lengths && (
        <dl className="ps-dl">
          <dt>Phylogenetic diversity</dt><dd>{f(pd, 3)}</dd>
          {m != null && <><dt>Including the root path</dt><dd>{f(pd + rootPath(tree, m), 3)}</dd></>}
          {mNode && !isTip(mNode) && <><dt>Their MRCA's height</dt><dd>{f(heightOf(mNode), 4)}</dd></>}
        </dl>
      )}
      <div className="ps-actions">
        <button className="ps-btn" onClick={() => { if (m != null) { setSelected(m); setMulti(new Set()); } }}>Select their clade (MRCA)</button>
        <button className="ps-btn" onClick={() => { treeEdit((t) => keepTips(t, tipNames), false); setMulti(new Set()); }}>Keep only these tips</button>
        {!confirm
          ? <button className="ps-btn danger" onClick={() => setConfirm(true)}>Drop these tips…</button>
          : <span className="ps-confirm">Drop {tipNames.length} tip{tipNames.length > 1 ? "s" : ""}? <button className="ps-btn danger" onClick={() => { treeEdit((t) => dropNames(t, tipNames), false); setMulti(new Set()); }}>Drop</button> <button className="ps-btn" onClick={() => setConfirm(false)}>Cancel</button></span>}
        <button className="ps-btn" onClick={onClose}>Clear selection</button>
      </div>
    </div>
  );
}
function heightOf(n) { return isTip(n) ? 0 : Math.max(...n.children.map((c) => (c.length || 0) + heightOf(c))); }
function keepTips(t, names) { const keep = new Set(names); const all = []; walk(t, (n) => { if (isTip(n)) all.push(n.name); }); return dropNames(t, all.filter((x) => !keep.has(x))); }
function dropNames(t, names) {
  const drop = new Set(names);
  const r = structuredClone(t);
  function rec(n) {
    if (isTip(n)) return drop.has(n.name) ? null : n;
    n.children = n.children.map(rec).filter(Boolean);
    if (!n.children.length) return null;
    if (n.children.length === 1) { const c = n.children[0]; if (n.length != null || c.length != null) c.length = (c.length || 0) + (n.length || 0); return c; }
    return n;
  }
  return rec(r) || r;
}

// ------------------------------------------------------------ search
export function SearchBox({ tree, query, setQuery, onPick }) {
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/_/g, " ");
    if (!q) return [];
    const out = []; walk(tree, (n) => { if (isTip(n) && n.name && n.name.toLowerCase().replace(/_/g, " ").includes(q)) out.push(n); });
    return out;
  }, [tree, query]);
  return (
    <div className="ps-search">
      <input className="ps-input" placeholder="Search tips" value={query} onChange={(e) => setQuery(e.target.value)} />
      {query.trim() && (
        <div className="ps-search-res">
          <div className="ps-dim">{matches.length} match{matches.length === 1 ? "" : "es"}{matches.length > 1 ? " · ⌘/Ctrl+click to add, ⇧+click for their clade" : ""}</div>
          {matches.slice(0, 200).map((n) => <button type="button" key={n.id} onClick={(e) => onPick(n.id, e)}>{highlight(n.name.replace(/_/g, " "), query.trim().replace(/_/g, " "))}</button>)}
          {matches.length > 1 && <button type="button" className="ps-mini" onClick={(e) => onPick(matches.map((n) => n.id), e)}>Select all {matches.length}</button>}
        </div>
      )}
    </div>
  );
}
function highlight(name, q) {
  const i = name.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return name;
  return <>{name.slice(0, i)}<mark>{name.slice(i, i + q.length)}</mark>{name.slice(i + q.length)}</>;
}

// ------------------------------------------------------------ notes
export function NoteEditor({ node, spec, setSpec }) {
  const cur = spec.notes?.items?.[node.id];
  const [text, setText] = useState(cur?.text || "");
  const [color, setColor] = useState(cur?.color || 0);
  const save = (t, c) => setSpec((s) => {
    const items = { ...(s.notes?.items || {}) };
    if (t.trim()) items[node.id] = { text: t.trim(), color: c }; else delete items[node.id];
    return { ...s, notes: { show: s.notes?.show !== false, items } };
  });
  return (
    <div className="ps-note-ed">
      <div className="ps-row-label"><b>Note</b></div>
      <textarea className="ps-input" rows={2} placeholder="Note for this node" value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(text, color); } }} />
      <div className="ps-note-row">
        {NOTE_COLORS.map((c, i) => <button type="button" key={c} title="Note colour" className={"ps-note-swatch" + (i === color ? " on" : "")} style={{ background: NOTE_FILLS[i], borderColor: c }} onClick={() => setColor(i)} />)}
        <button className="ps-btn" onClick={() => save(text, color)}>{cur ? "Update note" : "Save note"}</button>
        {cur && <button className="ps-btn danger" onClick={() => { setText(""); save("", color); }}>Remove</button>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ modals
function Modal({ title, onClose, children, wide }) {
  return (
    <div className="ps-modal-bg" onClick={onClose}>
      <div className={"ps-modal" + (wide ? " wide" : "")} onClick={(e) => e.stopPropagation()}>
        <div className="ps-modal-head"><h3>{title}</h3><button type="button" className="ps-x" title="Close" onClick={onClose}><X className="ps-ico" /></button></div>
        {children}
      </div>
    </div>
  );
}

export function LTTModal({ tree, onClose }) {
  const [logY, setLogY] = useState(true);
  const [bp, setBp] = useState(true);
  if (!hasLengths(tree)) return <Modal title="Lineages through time" onClose={onClose}><p>This tree has no branch lengths, so lineages through time need a time-scaled tree.</p></Modal>;
  const { pts, depth } = lttPoints(tree);
  const W = 520, H = 320, m = { l: 48, r: 14, t: 12, b: 40 };
  const x = d3.scaleLinear().domain(bp ? [depth, 0] : [0, depth]).range([m.l, W - m.r]);
  const maxN = d3.max(pts, (p) => p.n);
  const y = (logY ? d3.scaleLog().domain([1, Math.max(2, maxN)]) : d3.scaleLinear().domain([0, maxN])).range([H - m.b, m.t]).nice();
  const tx = (t) => x(bp ? depth - t : t);
  const d = "M" + pts.map((p) => `${tx(p.t).toFixed(2)},${y(Math.max(p.n, 1)).toFixed(2)}`).join("L");
  const svg = (
    <svg xmlns="http://www.w3.org/2000/svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`} fontFamily="Helvetica, Arial, sans-serif" fontSize="11">
      <g id="axes" stroke="#000" strokeWidth="0.8" fill="none"><path d={`M${m.l},${m.t}V${H - m.b}H${W - m.r}`} /></g>
      <g id="x-ticks">{x.ticks(6).map((t) => <g key={t}><path d={`M${x(t)},${H - m.b}v4`} stroke="#000" /><text x={x(t)} y={H - m.b + 16} textAnchor="middle">{t}</text></g>)}</g>
      <g id="y-ticks">{(logY ? y.ticks(4).filter((t) => [1, 2, 5].includes(Math.round(t / Math.pow(10, Math.floor(Math.log10(t)))))) : y.ticks(5)).map((t) => <g key={t}><path d={`M${m.l - 4},${y(t)}h4`} stroke="#000" /><text x={m.l - 7} y={y(t) + 4} textAnchor="end">{t}</text></g>)}</g>
      <text x={(m.l + W - m.r) / 2} y={H - 6} textAnchor="middle">{bp ? "Time before present" : "Time from root"}</text>
      <text transform={`translate(13 ${(m.t + H - m.b) / 2}) rotate(-90)`} textAnchor="middle">Lineages{logY ? " (log scale)" : ""}</text>
      <path id="ltt" d={d} fill="none" stroke="#2563EB" strokeWidth="1.5" />
    </svg>
  );
  const download = () => {
    const el = document.getElementById("ps-ltt-svg");
    const blob = new Blob([el.innerHTML], { type: "image/svg+xml" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "lineages-through-time.svg"; a.click();
  };
  const csv = () => {
    const blob = new Blob(["time_from_root,lineages\n" + pts.map((p) => `${p.t},${p.n}`).join("\n")], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "lineages-through-time.csv"; a.click();
  };
  return (
    <Modal title="Lineages through time" onClose={onClose} wide>
      <div id="ps-ltt-svg">{svg}</div>
      <div className="ps-actions row">
        <label><input type="checkbox" checked={logY} onChange={(e) => setLogY(e.target.checked)} /> Log scale</label>
        <label><input type="checkbox" checked={bp} onChange={(e) => setBp(e.target.checked)} /> Time before present</label>
        <button className="ps-btn" onClick={download}>Save SVG</button>
        <button className="ps-btn" onClick={csv}>Save CSV</button>
      </div>
    </Modal>
  );
}

export function SourceModal({ tree, notes, onClose, onApply }) {
  const [withN, setWithN] = useState(false);
  const original = toNewick(withN ? withNotes(tree, notes) : tree);
  const [text, setText] = useState(original);
  return (
    <Modal title="Newick source" onClose={onClose} wide>
      <p className="ps-dim">Edit the tree as text and apply it, or copy it.</p>
      <textarea className="ps-input ps-source" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      <div className="ps-actions row">
        {notes && Object.keys(notes).length > 0 && <label><input type="checkbox" checked={withN} onChange={(e) => { setWithN(e.target.checked); setText(toNewick(e.target.checked ? withNotes(tree, notes) : tree)); }} /> Include notes</label>}
        <button className="ps-btn" onClick={() => navigator.clipboard?.writeText(text)}>Copy</button>
        <button className="ps-btn primary" disabled={text === original} onClick={() => onApply(text)}>Apply changes</button>
      </div>
    </Modal>
  );
}

// Packages whose methods phyloScope uses; shown in How to cite and at the end of the tour
const REFS = [
  { pkg: "ggtree", why: "the layered approach to drawing trees, and the R code export",
    text: "Yu, G., Smith, D. K., Zhu, H., Guan, Y., & Lam, T. T.-Y. (2017). ggtree: an R package for visualization and annotation of phylogenetic trees with their covariates and other associated data. Methods in Ecology and Evolution, 8(1), 28–36. https://doi.org/10.1111/2041-210X.12628",
    bib: "@article{yu2017ggtree,\n  author  = {Yu, Guangchuang and Smith, David K. and Zhu, Huachen and Guan, Yi and Lam, Tommy Tsan-Yuk},\n  title   = {ggtree: an R package for visualization and annotation of phylogenetic trees with their covariates and other associated data},\n  journal = {Methods in Ecology and Evolution},\n  volume  = {8},\n  number  = {1},\n  pages   = {28--36},\n  year    = {2017},\n  doi     = {10.1111/2041-210X.12628}\n}" },
  { pkg: "ape", why: "tree handling, node numbering and Mk ancestral states",
    text: "Paradis, E., & Schliep, K. (2019). ape 5.0: an environment for modern phylogenetics and evolutionary analyses in R. Bioinformatics, 35(3), 526–528. https://doi.org/10.1093/bioinformatics/bty633",
    bib: "@article{paradis2019ape,\n  author  = {Paradis, Emmanuel and Schliep, Klaus},\n  title   = {ape 5.0: an environment for modern phylogenetics and evolutionary analyses in R},\n  journal = {Bioinformatics},\n  volume  = {35},\n  number  = {3},\n  pages   = {526--528},\n  year    = {2019},\n  doi     = {10.1093/bioinformatics/bty633}\n}" },
  { pkg: "phytools", why: "Brownian-motion ancestral states and their intervals (fastAnc)",
    text: "Revell, L. J. (2012). phytools: an R package for phylogenetic comparative biology (and other things). Methods in Ecology and Evolution, 3(2), 217–223. https://doi.org/10.1111/j.2041-210X.2011.00169.x",
    bib: "@article{revell2012phytools,\n  author  = {Revell, Liam J.},\n  title   = {phytools: an R package for phylogenetic comparative biology (and other things)},\n  journal = {Methods in Ecology and Evolution},\n  volume  = {3},\n  number  = {2},\n  pages   = {217--223},\n  year    = {2012},\n  doi     = {10.1111/j.2041-210X.2011.00169.x}\n}" },
];
const RPHYLOPIC = {
  text: "Gearty, W., & Jones, L. A. (2023). rphylopic: An R package for fetching, transforming, and visualising PhyloPic silhouettes. Methods in Ecology and Evolution, 14(11), 2700–2708. https://doi.org/10.1111/2041-210X.14221",
  bib: "@article{gearty2023rphylopic,\n  author  = {Gearty, William and Jones, Lewis A.},\n  title   = {rphylopic: An R package for fetching, transforming, and visualising PhyloPic silhouettes},\n  journal = {Methods in Ecology and Evolution},\n  volume  = {14},\n  number  = {11},\n  pages   = {2700--2708},\n  year    = {2023},\n  doi     = {10.1111/2041-210X.14221}\n}",
};

function CopyButton({ text, label = "Copy" }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="ps-mini" onClick={() => { navigator.clipboard?.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); }}>{done ? "Copied" : label}</button>;
}

export function CiteModal({ onClose, layers = [] }) {
  const apa = "Yaxley, K. J. (2026). phyloScope (Version 2.0) [Software]. https://keaghanjames.github.io/phylo-scope/";
  const bib = "@software{yaxley2026phyloscope,\n  author  = {Yaxley, Keaghan J.},\n  title   = {phyloScope},\n  version = {2.0},\n  year    = {2026},\n  url     = {https://keaghanjames.github.io/phylo-scope/}\n}";
  const credits = silhouetteCredits(layers);
  const usesSil = layers.some((l) => l.type === "silhouette");
  const allBib = [bib, ...REFS.map((r) => r.bib), ...(usesSil ? [RPHYLOPIC.bib] : [])].join("\n\n");
  return (
    <Modal title="How to cite" onClose={onClose} wide>
      <div className="ps-cite">
        <div className="ps-cite-head"><h4>phyloScope</h4><CopyButton text={apa} /><CopyButton text={bib} label="Copy BibTeX" /></div>
        <p className="ps-ref">{apa}</p>
      </div>
      <div className="ps-cite">
        <div className="ps-cite-head"><h4>Please also cite the R packages it builds on</h4></div>
        <p className="ps-dim">phyloScope is a point-and-click route to methods from these packages, so credit belongs with them too.</p>
        {REFS.map((r) => (
          <div key={r.pkg} className="ps-ref-row">
            <p className="ps-ref"><b>{r.pkg}</b> <span className="ps-dim">for {r.why}</span><br />{r.text}</p>
            <CopyButton text={r.text} />
          </div>
        ))}
      </div>
      <div className="ps-cite">
        <div className="ps-cite-head"><h4>Silhouettes from PhyloPic</h4></div>
        <p className="ps-ref">Silhouettes come from <a href="https://www.phylopic.org" target="_blank" rel="noreferrer">PhyloPic</a>, a free database of organism silhouettes drawn by many contributors. Mentioning PhyloPic is appreciated, and silhouettes under a CC BY licence must credit their creator. If you redraw the figure in R, rphylopic fetches the same images.</p>
        {credits.sentence
          ? <div className="ps-ref-row"><p className="ps-ref"><span className="ps-dim">For this figure:</span><br />{credits.sentence}</p><CopyButton text={credits.sentence} /></div>
          : <p className="ps-dim">This figure has no PhyloPic silhouettes, so it needs no image credits.</p>}
        {usesSil && <div className="ps-ref-row"><p className="ps-ref"><b>rphylopic</b> <span className="ps-dim">if you use the R export</span><br />{RPHYLOPIC.text}</p><CopyButton text={RPHYLOPIC.text} /></div>}
      </div>
      <div className="ps-modal-actions"><CopyButton text={allBib} label="Copy all as BibTeX" /></div>
    </Modal>
  );
}

export function WhatsNewModal({ onClose, onTour, build }) {
  return (
    <Modal title="phyloScope 2.0" onClose={onClose} wide>
      <p className="ps-news-lede">phyloScope is now a studio for publication-quality tree figures. Build a figure from layers, set it to the size the journal prints, and export editable SVG or PDF, or the ggtree code that redraws it in R.</p>
      <h4 className="ps-news-head">New in 2.0</h4>
      <ul className="ps-news">
        <li><b>Layers:</b> tip and node labels, support symbols, clade highlights and labels, heatmaps, bars, dot plots, time axes, geological scales and text boxes.</li>
        <li><b>Layouts:</b> rectangular, rounded, slanted, curved, elliptic, circular, fan and unrooted, with clades collapsed to triangles sized by their species.</li>
        <li><b>Your data:</b> load a CSV, edit it in the app, rename columns and categories, and make colour schemes from hex codes.</li>
        <li><b>Ancestral states:</b> an Mk model for categories and Brownian motion with 95% intervals for numbers, or your own reconstructions from R.</li>
        <li><b>Silhouettes:</b> PhyloPic images placed anywhere, in any colour, with the credits written for you.</li>
        <li><b>Back to R:</b> export ggtree code that redraws the figure.</li>
        <li><b>Big trees:</b> zoom deep into trees of thousands of tips, like the 4,065 mammals in the examples, and drag to move around.</li>
      </ul>
      <h4 className="ps-news-head">Still here from 1.0</h4>
      <p className="ps-news-lede">⌘/Ctrl+click groups with phylogenetic diversity, ⇧+click clades, tip search, notes on nodes, lineages through time and the Newick source. The 1.0 viewer itself is at <a href="?classic">the classic viewer</a>.</p>
      <p className="ps-dim">phyloScope builds on ggtree, ape and phytools in R. How to cite lists their references.</p>
      <div className="ps-modal-actions">
        {build && <span className="ps-build ps-news-build">Build {build}</span>}
        <button type="button" className="ps-btn" onClick={onClose}>Close</button>
        {onTour && <button type="button" className="ps-btn primary" onClick={onTour}>Take the tour</button>}
      </div>
    </Modal>
  );
}

const FORMSPREE_ENDPOINT = "https://formspree.io/f/xgorpzja"; // phyloScope 1's feedback form
export function FeedbackModal({ onClose }) {
  const [email, setEmail] = useState("");
  const [type, setType] = useState("bug");
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState("idle");
  const send = async () => {
    setStatus("sending");
    try {
      const r = await fetch(FORMSPREE_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ email, type, message, version: "2.0" }) });
      setStatus(r.ok ? "success" : "error");
    } catch { setStatus("error"); }
  };
  return (
    <Modal title="Share feedback" onClose={onClose}>
      {status === "success" ? <p>Thanks for the feedback! We'll take a look and be in touch if needed.</p> : (
        <div className="ps-feedback">
          <label>Email<input className="ps-input" type="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label>Type<select className="ps-input" value={type} onChange={(e) => setType(e.target.value)}><option value="bug">Bug report</option><option value="feature">Feature request</option><option value="general">General comment</option></select></label>
          <label>Message<textarea className="ps-input" rows={5} placeholder="A bug, an idea or a comment" value={message} onChange={(e) => setMessage(e.target.value)} /></label>
          {status === "error" && <p className="ps-warn">Something went wrong. Please try again.</p>}
          <div className="ps-actions row"><button className="ps-btn primary" disabled={!email.includes("@") || !message.trim() || status === "sending"} onClick={send}>{status === "sending" ? "Sending…" : "Send"}</button></div>
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------ data table editor
export function DataTableModal({ table, tree, onChange, onClose }) {
  const [sort, setSort] = useState("tree");
  const [newCol, setNewCol] = useState("");
  const cols = table.columns.filter((c) => c.name !== table.key);
  const order = useMemo(() => {
    const tipOrder = new Map(); let i = 0; walk(tree, (n) => { if (isTip(n)) tipOrder.set(String(n.name).toLowerCase().replace(/[\s_]+/g, "_"), i++); });
    const key = (r) => String(r[table.key] ?? "").toLowerCase().replace(/[\s_]+/g, "_");
    const rows = table.rows.map((r, idx) => ({ r, idx }));
    if (sort === "alpha") rows.sort((a, b) => String(a.r[table.key]).localeCompare(String(b.r[table.key])));
    else rows.sort((a, b) => (tipOrder.get(key(a.r)) ?? 1e9) - (tipOrder.get(key(b.r)) ?? 1e9));
    return rows;
  }, [table, tree, sort]);
  const setCell = (idx, col, raw) => {
    const t = raw.trim();
    const v = t === "" || /^(NA|na|N\/A|n\/a|null|NULL|-)$/.test(t) ? null : cols.find((c) => c.name === col)?.type === "continuous" && !isNaN(Number(t)) ? Number(t) : t;
    onChange({ ...table, rows: table.rows.map((r, i) => (i === idx ? { ...r, [col]: v } : r)) }, "cell:" + idx + ":" + col);
  };
  const addCol = () => {
    const name = newCol.trim();
    if (!name || table.columns.some((c) => c.name === name)) return;
    onChange({ ...table, columns: [...table.columns, { name, type: "discrete" }], rows: table.rows.map((r) => ({ ...r, [name]: null })) });
    setNewCol("");
  };
  return (
    <Modal title="Data table" onClose={onClose} wide>
      <div className="ps-actions row">
        <span className="ps-dim">Rows in</span>
        <button className={"ps-mini" + (sort === "tree" ? " on" : "")} onClick={() => setSort("tree")}>tree order</button>
        <button className={"ps-mini" + (sort === "alpha" ? " on" : "")} onClick={() => setSort("alpha")}>A–Z</button>
        <span className="ps-sep" />
        <input className="ps-input" placeholder="Column name" value={newCol} onChange={(e) => setNewCol(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addCol(); }} />
        <button className="ps-btn" onClick={addCol}>Add column</button>
      </div>
      <div className="ps-table-wrap">
        <table className="ps-table">
          <thead><tr><th>{table.key}</th>{cols.map((c) => <th key={c.name}>{c.name}<small>{c.type === "continuous" ? " (number)" : ""}</small></th>)}</tr></thead>
          <tbody>{order.map(({ r, idx }) => (
            <tr key={idx}><td className="key">{String(r[table.key]).replace(/_/g, " ")}</td>
              {cols.map((c) => <td key={c.name}><input defaultValue={r[c.name] ?? ""} onBlur={(e) => { if (e.target.value !== String(r[c.name] ?? "")) setCell(idx, c.name, e.target.value); }} onKeyDown={(e) => { if (e.key === "Enter") e.target.blur(); }} /></td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="ps-dim">Blank, NA or – means missing. A column becomes numeric when all its values are numbers.</p>
    </Modal>
  );
}

// Collapse, label or highlight every group named in a data column (orders, families, genera…)
export function GroupsModal({ tree, rowOf, columns, onApply, onClose }) {
  const [col, setCol] = useState(columns[0] || "");
  const [minN, setMinN] = useState(2);
  const [allowPara, setAllowPara] = useState(false);
  const groups = useMemo(() => (col ? groupsByColumn(tree, rowOf, col) : []), [tree, rowOf, col]);
  const [off, setOff] = useState(() => new Set());
  const usable = (g) => g.n >= minN && (g.mono || allowPara);
  const chosen = groups.filter((g) => usable(g) && !off.has(g.value));
  // two groups that share an MRCA (or nest) can't both be collapsed
  const toggle = (v) => setOff((o) => { const n = new Set(o); if (n.has(v)) n.delete(v); else n.add(v); return n; });
  if (!columns.length) return <Modal title="Clades from a data column" onClose={onClose}><p>Load a data table with a column that names groups, such as order, family or genus.</p></Modal>;
  return (
    <Modal title="Clades from a data column" onClose={onClose} wide>
      <p className="ps-muted">Find the clade for each group in a column, then collapse, label or highlight them all at once.</p>
      <div className="ps-groups-ctl">
        <label>Column <select className="ps-input" value={col} onChange={(e) => { setCol(e.target.value); setOff(new Set()); }}>{columns.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Smallest group <input className="ps-input" type="number" min={1} value={minN} onChange={(e) => setMinN(Math.max(1, Number(e.target.value) || 1))} style={{ width: 64 }} /></label>
        <label className="ps-check"><input type="checkbox" checked={allowPara} onChange={(e) => setAllowPara(e.target.checked)} /> Include groups that aren&apos;t monophyletic (uses their MRCA)</label>
      </div>
      <div className="ps-table-wrap" style={{ maxHeight: 320 }}>
        <table className="ps-table"><thead><tr><th></th><th>Group</th><th>Tips</th><th>Clade</th></tr></thead>
          <tbody>{groups.map((g) => (
            <tr key={g.value} className={usable(g) ? "" : "ps-dim"}>
              <td><input type="checkbox" disabled={!usable(g)} checked={usable(g) && !off.has(g.value)} onChange={() => toggle(g.value)} /></td>
              <td>{g.value}</td><td>{g.n}</td>
              <td>{g.n < 2 ? "single tip" : g.mono ? "monophyletic" : `not monophyletic (${g.intruders} other tip${g.intruders === 1 ? "" : "s"} inside)`}</td>
            </tr>))}</tbody></table>
      </div>
      <div className="ps-actions row" style={{ marginTop: 12 }}>
        <span className="ps-muted">{chosen.length} selected</span>
        <button className="ps-btn primary" disabled={!chosen.length} onClick={() => { onApply("collapse", chosen); onClose(); }}>Collapse to triangles</button>
        <button className="ps-btn" disabled={!chosen.length} onClick={() => { onApply("label", chosen); onClose(); }}>Label clades</button>
        <button className="ps-btn" disabled={!chosen.length} onClick={() => { onApply("highlight", chosen); onClose(); }}>Highlight clades</button>
        <button className="ps-btn" disabled={!chosen.length} onClick={() => { onApply("silhouette", chosen); onClose(); }}>Add silhouettes</button>
      </div>
    </Modal>
  );
}
