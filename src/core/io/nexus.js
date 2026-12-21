import { parseNewick } from "./newick.js";

// Parse a NEXUS file and return [{ name, tree }] for every TREE statement.
// Handles TRANSLATE tables, BEAST / MrBayes [&...] annotations and plain comments.
export function parseNexus(text) {
  if (!/^\s*#NEXUS/i.test(text)) throw new Error("Not a NEXUS file");
  const blockRe = /BEGIN\s+TREES\s*;([\s\S]*?)END(?:BLOCK)?\s*;/gi;
  const trees = [];
  let m;
  while ((m = blockRe.exec(text))) {
    const block = m[1];
    const translate = {};
    const tr = block.match(/TRANSLATE\s+([\s\S]*?);/i);
    if (tr) {
      splitOutsideQuotes(tr[1], ",").forEach((entry) => {
        const e = entry.trim();
        const mm = e.match(/^(\S+)\s+([\s\S]+)$/);
        if (mm) translate[mm[1]] = mm[2].trim().replace(/^['"]|['"]$/g, "");
      });
    }
    const treeRe = /\bTREE\s+(\*\s*)?([^=\s]+)\s*=\s*/gi;
    let t;
    while ((t = treeRe.exec(block))) {
      const start = treeRe.lastIndex;
      const end = findStatementEnd(block, start);
      let nwk = block.slice(start, end);
      // drop leading rooting comments like [&R] / [&U]
      nwk = nwk.replace(/^\s*\[&[RU]\]\s*/i, "");
      const tree = parseNewick(nwk + ";");
      if (Object.keys(translate).length) applyTranslate(tree, translate);
      trees.push({ name: t[2].replace(/^['"]|['"]$/g, ""), tree });
      treeRe.lastIndex = end + 1;
    }
  }
  if (!trees.length) throw new Error("No TREE statements found in NEXUS file");
  return trees;
}

function findStatementEnd(s, from) {
  let depth = 0; let q = null;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === ";" && depth === 0) return i;
  }
  return s.length;
}

function splitOutsideQuotes(s, sep) {
  const out = []; let cur = ""; let q = null;
  for (const c of s) {
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (c === sep) { out.push(cur); cur = ""; } else cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function applyTranslate(node, map) {
  if ((!node.children || !node.children.length) && map[node.name] !== undefined) node.name = map[node.name];
  (node.children || []).forEach((c) => applyTranslate(c, map));
}

export function parseTreeText(text) {
  const t = text.trim();
  if (/^#NEXUS/i.test(t)) return parseNexus(t);
  // one or more newick trees separated by ';'
  const parts = [];
  let depth = 0; let q = null; let cur = "";
  for (const c of t) {
    cur += c;
    if (q) { if (c === q) q = null; continue; }
    if (c === "'" || c === '"') q = c;
    else if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === ";" && depth === 0) { parts.push(cur); cur = ""; }
  }
  if (cur.trim()) parts.push(cur + ";");
  return parts.filter((p) => p.trim().length > 1).map((p, i) => ({ name: `tree ${i + 1}`, tree: parseNewick(p) }));
}
