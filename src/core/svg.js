// Scene graph -> SVG string. Units are points; groups keep their ids so
// Illustrator / Inkscape show them as named layers and groups.
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function attrs(a) {
  let out = "";
  for (const [k, v] of Object.entries(a)) {
    if (v === undefined || v === null || v === false) continue;
    out += ` ${k}="${esc(v)}"`;
  }
  return out;
}

function node(n, indent, opts) {
  const pad = opts.pretty ? "  ".repeat(indent) : "";
  const nl = opts.pretty ? "\n" : "";
  const a = { ...n.a };
  if (!opts.interactive) { for (const k of Object.keys(a)) if (k.startsWith("data-")) delete a[k]; }
  if (n.t === "text") return `${pad}<text${attrs(a)}>${esc(n.text ?? "")}</text>${nl}`;
  if (!n.c || !n.c.length) {
    if (n.t === "g") return ""; // drop empty groups
    return `${pad}<${n.t}${attrs(a)}/>${nl}`;
  }
  const kids = n.c.filter(Boolean).map((c) => node(c, indent + 1, opts)).join("");
  if (n.t === "g" && !kids) return "";
  return `${pad}<${n.t}${attrs(a)}>${nl}${kids}${pad}</${n.t}>${nl}`;
}

export function sceneToSVG(fig, opts = {}) {
  const o = { pretty: true, interactive: false, ...opts };
  const w = Math.round(fig.width * 100) / 100, h = Math.round(fig.height * 100) / 100;
  const head = `<?xml version="1.0" encoding="UTF-8"?>\n`;
  const sw = o.displayWidth != null ? `${Math.round(o.displayWidth)}` : `${w}pt`;
  const sh = o.displayHeight != null ? `${Math.round(o.displayHeight)}` : `${h}pt`;
  const open = `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${sw}" height="${sh}" viewBox="0 0 ${w} ${h}">\n`;
  const meta = `  <title>${esc(o.title || "phyloScope figure")}</title>\n  <desc>Made with phyloScope 2.0. 1 unit = 1 pt. Text is live text in a PDF standard font.</desc>\n`;
  return (o.standalone === false ? "" : head) + open + meta + node(fig.scene, 1, o) + "</svg>\n";
}
