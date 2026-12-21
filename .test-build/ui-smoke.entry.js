import { createRoot } from "react-dom/client";
import { act, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import * as d3 from "d3";
import { jsPDF } from "jspdf";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
//#region src/core/io/newick.js
function parseAnnotationContent(str) {
	const out = {};
	if (/^NHX:/i.test(str)) {
		str.slice(4).split(":").forEach((kv) => {
			const k = kv.indexOf("=");
			if (k > 0) out[kv.slice(0, k).trim()] = coerce(kv.slice(k + 1).trim());
		});
		return out;
	}
	let j = 0;
	while (j < str.length) {
		let key = "";
		while (j < str.length && str[j] !== "=" && str[j] !== ",") key += str[j++];
		key = key.trim().replace(/^&/, "");
		if (j >= str.length || str[j] === ",") {
			if (key) out[key] = true;
			j++;
			continue;
		}
		j++;
		let val = "";
		if (str[j] === "{") {
			let depth = 0;
			while (j < str.length) {
				const c = str[j++];
				if (c === "{") depth++;
				if (c === "}") depth--;
				val += c;
				if (depth === 0) break;
			}
		} else if (str[j] === "\"" || str[j] === "'") {
			const q = str[j++];
			while (j < str.length && str[j] !== q) val += str[j++];
			j++;
		} else while (j < str.length && str[j] !== ",") val += str[j++];
		if (key) out[key] = coerce(val.trim());
		if (str[j] === ",") j++;
	}
	return out;
}
function coerce(v) {
	if (typeof v !== "string") return v;
	if (v.startsWith("{") && v.endsWith("}")) return splitTop(v.slice(1, -1)).map((p) => coerce(p.trim()));
	if (v !== "" && !isNaN(Number(v))) return Number(v);
	return v.replace(/^["']|["']$/g, "");
}
function splitTop(s) {
	const out = [];
	let depth = 0;
	let cur = "";
	for (const c of s) {
		if (c === "{") depth++;
		if (c === "}") depth--;
		if (c === "," && depth === 0) {
			out.push(cur);
			cur = "";
		} else cur += c;
	}
	if (cur !== "") out.push(cur);
	return out;
}
function parseNewick(input) {
	const s = input.trim();
	let i = 0;
	const n = s.length;
	function skipWs() {
		while (i < n && /\s/.test(s[i])) i++;
	}
	function readComments(node) {
		skipWs();
		while (s[i] === "[") {
			let depth = 0;
			let content = "";
			while (i < n) {
				const c = s[i++];
				if (c === "[") {
					depth++;
					if (depth === 1) continue;
				}
				if (c === "]") {
					depth--;
					if (depth === 0) break;
				}
				content += c;
			}
			if (content.startsWith("&") && node) node.annotations = Object.assign(node.annotations || {}, parseAnnotationContent(content.slice(1)));
			skipWs();
		}
	}
	function readLabel() {
		skipWs();
		if (s[i] === "'" || s[i] === "\"") {
			const q = s[i++];
			let out = "";
			while (i < n) {
				if (s[i] === q) {
					if (s[i + 1] === q) {
						out += q;
						i += 2;
						continue;
					}
					i++;
					break;
				}
				out += s[i++];
			}
			return out;
		}
		let out = "";
		while (i < n && !":,();[".includes(s[i])) out += s[i++];
		return out.trim();
	}
	function parseNode() {
		const node = {
			name: "",
			length: null,
			children: [],
			annotations: null
		};
		skipWs();
		readComments(null);
		if (s[i] === "(") {
			i++;
			node.children.push(parseNode());
			skipWs();
			while (s[i] === ",") {
				i++;
				node.children.push(parseNode());
				skipWs();
			}
			if (s[i] !== ")") throw new Error(`Expected ')' at position ${i}`);
			i++;
		}
		readComments(node);
		node.name = readLabel();
		readComments(node);
		if (s[i] === ":") {
			i++;
			readComments(node);
			skipWs();
			let len = "";
			while (i < n && !",();[".includes(s[i]) && !/\s/.test(s[i])) len += s[i++];
			const v = parseFloat(len);
			node.length = isNaN(v) ? null : v;
			readComments(node);
		}
		return node;
	}
	const root = parseNode();
	skipWs();
	if (i < n && s[i] !== ";") throw new Error(`Unexpected '${s[i]}' at position ${i}`);
	return root;
}
function quoteLabel(name) {
	if (!name) return "";
	if (/[\s:,();[\]'"]/.test(name)) return "'" + name.replace(/'/g, "''") + "'";
	return name;
}
function fmtAnnotationValue(v) {
	if (Array.isArray(v)) return "{" + v.map(fmtAnnotationValue).join(",") + "}";
	if (typeof v === "string" && /[,=\s]/.test(v)) return "\"" + v + "\"";
	return String(v);
}
function toNewick(node, opts = {}) {
	const withAnn = opts.annotations !== false;
	function rec(nd) {
		let out = "";
		if (nd.children && nd.children.length) out += "(" + nd.children.map(rec).join(",") + ")";
		out += quoteLabel(nd.name);
		if (withAnn && nd.annotations && Object.keys(nd.annotations).length) out += "[&" + Object.entries(nd.annotations).map(([k, v]) => k + "=" + fmtAnnotationValue(v)).join(",") + "]";
		if (nd.length != null) out += ":" + nd.length;
		return out;
	}
	return rec(node) + ";";
}
//#endregion
//#region src/core/io/nexus.js
function parseNexus(text) {
	if (!/^\s*#NEXUS/i.test(text)) throw new Error("Not a NEXUS file");
	const blockRe = /BEGIN\s+TREES\s*;([\s\S]*?)END(?:BLOCK)?\s*;/gi;
	const trees = [];
	let m;
	while (m = blockRe.exec(text)) {
		const block = m[1];
		const translate = {};
		const tr = block.match(/TRANSLATE\s+([\s\S]*?);/i);
		if (tr) splitOutsideQuotes(tr[1], ",").forEach((entry) => {
			const mm = entry.trim().match(/^(\S+)\s+([\s\S]+)$/);
			if (mm) translate[mm[1]] = mm[2].trim().replace(/^['"]|['"]$/g, "");
		});
		const treeRe = /\bTREE\s+(\*\s*)?([^=\s]+)\s*=\s*/gi;
		let t;
		while (t = treeRe.exec(block)) {
			const start = treeRe.lastIndex;
			const end = findStatementEnd(block, start);
			let nwk = block.slice(start, end);
			nwk = nwk.replace(/^\s*\[&[RU]\]\s*/i, "");
			const tree = parseNewick(nwk + ";");
			if (Object.keys(translate).length) applyTranslate(tree, translate);
			trees.push({
				name: t[2].replace(/^['"]|['"]$/g, ""),
				tree
			});
			treeRe.lastIndex = end + 1;
		}
	}
	if (!trees.length) throw new Error("No TREE statements found in NEXUS file");
	return trees;
}
function findStatementEnd(s, from) {
	let depth = 0;
	let q = null;
	for (let i = from; i < s.length; i++) {
		const c = s[i];
		if (q) {
			if (c === q) q = null;
			continue;
		}
		if (c === "'" || c === "\"") {
			q = c;
			continue;
		}
		if (c === "[") depth++;
		else if (c === "]") depth--;
		else if (c === ";" && depth === 0) return i;
	}
	return s.length;
}
function splitOutsideQuotes(s, sep) {
	const out = [];
	let cur = "";
	let q = null;
	for (const c of s) {
		if (q) {
			cur += c;
			if (c === q) q = null;
			continue;
		}
		if (c === "'" || c === "\"") {
			q = c;
			cur += c;
			continue;
		}
		if (c === sep) {
			out.push(cur);
			cur = "";
		} else cur += c;
	}
	if (cur.trim()) out.push(cur);
	return out;
}
function applyTranslate(node, map) {
	if ((!node.children || !node.children.length) && map[node.name] !== void 0) node.name = map[node.name];
	(node.children || []).forEach((c) => applyTranslate(c, map));
}
function parseTreeText(text) {
	const t = text.trim();
	if (/^#NEXUS/i.test(t)) return parseNexus(t);
	const parts = [];
	let depth = 0;
	let q = null;
	let cur = "";
	for (const c of t) {
		cur += c;
		if (q) {
			if (c === q) q = null;
			continue;
		}
		if (c === "'" || c === "\"") q = c;
		else if (c === "[") depth++;
		else if (c === "]") depth--;
		else if (c === ";" && depth === 0) {
			parts.push(cur);
			cur = "";
		}
	}
	if (cur.trim()) parts.push(cur + ";");
	return parts.filter((p) => p.trim().length > 1).map((p, i) => ({
		name: `tree ${i + 1}`,
		tree: parseNewick(p)
	}));
}
//#endregion
//#region src/core/io/table.js
var NA_RE = /^(NA|N\/A|n\/a|na|null|NULL|NaN|-|\?)$/;
function parseDelimited(text) {
	const clean = text.replace(/^\uFEFF/, "");
	const firstLine = clean.split(/\r?\n/)[0] || "";
	const delim = (firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length ? "	" : (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : ",";
	const rows = [];
	let row = [];
	let cur = "";
	let q = false;
	for (let i = 0; i < clean.length; i++) {
		const c = clean[i];
		if (q) {
			if (c === "\"") if (clean[i + 1] === "\"") {
				cur += "\"";
				i++;
			} else q = false;
			else cur += c;
			continue;
		}
		if (c === "\"") {
			q = true;
			continue;
		}
		if (c === delim) {
			row.push(cur);
			cur = "";
			continue;
		}
		if (c === "\n" || c === "\r") {
			if (c === "\r" && clean[i + 1] === "\n") i++;
			row.push(cur);
			cur = "";
			if (row.some((v) => v.trim() !== "")) rows.push(row);
			row = [];
			continue;
		}
		cur += c;
	}
	row.push(cur);
	if (row.some((v) => v.trim() !== "")) rows.push(row);
	if (rows.length < 2) throw new Error("Table needs a header row and at least one data row");
	const headers = rows[0].map((h, i) => h.trim() || (i === 0 ? "label" : `V${i}`));
	const records = rows.slice(1).map((r) => {
		const o = {};
		headers.forEach((h, i) => {
			const v = (r[i] ?? "").trim();
			o[h] = v === "" || NA_RE.test(v) ? null : v;
		});
		return o;
	});
	const columns = headers.map((h, i) => ({
		name: h,
		type: i === 0 ? "key" : detectType(records.map((r) => r[h]))
	}));
	columns.forEach((c) => {
		if (c.type === "continuous") records.forEach((r) => {
			if (r[c.name] != null) r[c.name] = Number(r[c.name]);
		});
	});
	return {
		key: headers[0],
		columns,
		rows: records
	};
}
function detectType(values) {
	const v = values.filter((x) => x != null);
	if (!v.length) return "discrete";
	if (!v.every((x) => !isNaN(Number(x)))) return "discrete";
	if (new Set(v).size <= 2 && v.every((x) => /^-?\d+$/.test(String(x)))) return "discrete";
	return "continuous";
}
function toCSV(table) {
	const esc = (v) => v == null ? "NA" : /[",\n]/.test(String(v)) ? "\"" + String(v).replace(/"/g, "\"\"") + "\"" : String(v);
	const cols = table.columns.map((c) => c.name);
	return [cols.join(","), ...table.rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}
//#endregion
//#region src/core/tree.js
var isTip = (n) => !n.children || n.children.length === 0;
function clone(root) {
	return structuredClone(root);
}
function walk(root, fn, parent = null, depth = 0) {
	fn(root, parent, depth);
	(root.children || []).forEach((c) => walk(c, fn, root, depth + 1));
}
function postorder(root, fn, parent = null) {
	(root.children || []).forEach((c) => postorder(c, fn, root));
	fn(root, parent);
}
function assignIds(root) {
	let max = -1;
	walk(root, (n) => {
		if (Number.isInteger(n.id)) max = Math.max(max, n.id);
	});
	walk(root, (n) => {
		if (!Number.isInteger(n.id)) n.id = ++max;
		if (!n.children) n.children = [];
		if (n.annotations === void 0) n.annotations = null;
	});
	return root;
}
function indexTree(root) {
	const byId = /* @__PURE__ */ new Map();
	const parent = /* @__PURE__ */ new Map();
	const list = [];
	const tips = [];
	walk(root, (n, p) => {
		byId.set(n.id, n);
		parent.set(n.id, p ? p.id : null);
		list.push(n);
		if (isTip(n)) tips.push(n);
	});
	return {
		root,
		byId,
		parent,
		list,
		tips
	};
}
function tipNames(root) {
	const out = [];
	walk(root, (n) => {
		if (isTip(n)) out.push(n.name);
	});
	return out;
}
function countTips(n) {
	return isTip(n) ? 1 : n.children.reduce((s, c) => s + countTips(c), 0);
}
function findById(root, id) {
	let f = null;
	walk(root, (n) => {
		if (n.id === id) f = n;
	});
	return f;
}
function descendantTips(node) {
	const out = [];
	walk(node, (n) => {
		if (isTip(n)) out.push(n);
	});
	return out;
}
function mrca(root, ids) {
	const idx = indexTree(root);
	const paths = ids.map((id) => {
		const p = [];
		let cur = id;
		while (cur != null) {
			p.unshift(cur);
			cur = idx.parent.get(cur);
		}
		return p;
	});
	if (!paths.length) return null;
	let res = null;
	for (let i = 0; i < Math.min(...paths.map((p) => p.length)); i++) if (paths.every((p) => p[i] === paths[0][i])) res = paths[0][i];
	else break;
	return res;
}
function mrcaByNames(root, names) {
	const want = new Set(names);
	const ids = [];
	walk(root, (n) => {
		if (isTip(n) && want.has(n.name)) ids.push(n.id);
	});
	return ids.length ? mrca(root, ids) : null;
}
function ladderize(root, rightHeavy = true) {
	const r = clone(root);
	postorder(r, (n) => {
		if (!isTip(n)) n.children.sort((a, b) => rightHeavy ? countTips(a) - countTips(b) : countTips(b) - countTips(a));
	});
	return r;
}
function rotate(root, id) {
	const r = clone(root);
	const n = findById(r, id);
	if (n && !isTip(n)) n.children.reverse();
	return r;
}
function extract(root, id) {
	const n = findById(root, id);
	if (!n) return root;
	const r = clone(n);
	r.length = null;
	return r;
}
function dropTips(root, names) {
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
	return rec(r) || r;
}
function reroot(root, id, pos = .5) {
	const r = clone(root);
	const idx = indexTree(r);
	const target = idx.byId.get(id);
	if (!target || target === r) return r;
	let maxId = Math.max(...idx.list.map((n) => n.id));
	const path = [];
	for (let cur = target.id; cur != null; cur = idx.parent.get(cur)) path.unshift(idx.byId.get(cur));
	const L = target.length || 0;
	const parent = path[path.length - 2];
	parent.children = parent.children.filter((c) => c !== target);
	for (let i = path.length - 2; i > 0; i--) {
		const child = path[i];
		const up = path[i - 1];
		up.children = up.children.filter((c) => c !== child);
		child.children.push(up);
	}
	const lens = path.map((n) => n.length);
	for (let i = 0; i < path.length - 1; i++) path[i].length = lens[i + 1];
	const newRoot = {
		id: ++maxId,
		name: "",
		length: null,
		annotations: null,
		children: []
	};
	target.length = L * pos;
	parent.length = L * (1 - pos);
	if (target.annotations || parent.annotations) {}
	newRoot.children = [target, parent];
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
function midpointRoot(root) {
	const idx = indexTree(root);
	const adj = /* @__PURE__ */ new Map();
	idx.list.forEach((n) => adj.set(n.id, []));
	idx.list.forEach((n) => {
		const p = idx.parent.get(n.id);
		if (p != null) {
			adj.get(n.id).push([p, n.length || 0]);
			adj.get(p).push([n.id, n.length || 0]);
		}
	});
	function farthest(src) {
		const dist = new Map([[src, 0]]);
		const prev = /* @__PURE__ */ new Map();
		const stack = [src];
		while (stack.length) {
			const u = stack.pop();
			for (const [v, w] of adj.get(u)) if (!dist.has(v)) {
				dist.set(v, dist.get(u) + w);
				prev.set(v, u);
				stack.push(v);
			}
		}
		let best = src;
		idx.tips.forEach((t) => {
			if (dist.get(t.id) > dist.get(best)) best = t.id;
		});
		return {
			best,
			dist,
			prev
		};
	}
	const a = farthest(idx.tips[0].id).best;
	const { best: b, dist, prev } = farthest(a);
	const half = dist.get(b) / 2;
	let cur = b;
	while (prev.has(cur)) {
		const p = prev.get(cur);
		if (dist.get(p) <= half) {
			const child = idx.parent.get(cur) === p ? cur : p;
			const edgeLen = idx.byId.get(child).length || 0;
			const distAtChild = dist.get(child);
			const pos = edgeLen ? Math.abs(distAtChild - half) / edgeLen : .5;
			return reroot(root, child, Math.min(1, Math.max(0, pos)));
		}
		cur = p;
	}
	return root;
}
function supportOf(n, key = "auto") {
	if (isTip(n)) return null;
	if (key !== "auto" && key !== "label") {
		const v = n.annotations?.[key];
		return typeof v === "number" ? v : v != null && !isNaN(Number(v)) ? Number(v) : null;
	}
	if (n.name && !isNaN(Number(n.name))) return Number(n.name);
	if (key === "label") return null;
	for (const k of [
		"posterior",
		"prob",
		"support",
		"bootstrap",
		"B"
	]) {
		const v = n.annotations?.[k];
		if (v != null && !isNaN(Number(v))) return Number(v);
	}
	return null;
}
function annotationKeys(root) {
	const keys = /* @__PURE__ */ new Set();
	walk(root, (n) => {
		if (n.annotations) Object.keys(n.annotations).forEach((k) => keys.add(k));
	});
	return [...keys];
}
//#endregion
//#region src/core/layout.js
function computeLayout(root, opts = {}) {
	const { branchLengths = "lengths", collapsed = /* @__PURE__ */ new Set(), collapseSlots = 2, scale = /* @__PURE__ */ new Map(), rootEdge = 0 } = opts;
	const useLengths = branchLengths === "lengths" && hasAnyLength(root);
	const nodes = /* @__PURE__ */ new Map();
	const tips = [];
	let cursor = 0;
	(function rec(n, parent, d, factor) {
		const coll = collapsed.has(n.id) && !isTip(n);
		const f = factor * (scale.get(n.id) || 1);
		const info = {
			node: n,
			parentId: parent ? parent.id : null,
			depth: d,
			pos: 0,
			tip: isTip(n) || coll,
			collapsed: coll,
			factor: f
		};
		nodes.set(n.id, info);
		if (info.tip) {
			const w = (coll ? collapseSlots : 1) * f;
			info.span = [cursor, cursor + w];
			info.pos = cursor + w / 2;
			cursor += w;
			tips.push(info);
			return;
		}
		n.children.forEach((c) => rec(c, n, d + (useLengths ? c.length || 0 : 1), f));
	})(root, null, rootEdge, 1);
	(function post(n) {
		const info = nodes.get(n.id);
		if (info.tip) return info;
		const kids = n.children.map(post);
		info.pos = (kids[0].pos + kids[kids.length - 1].pos) / 2;
		info.span = [kids[0].span[0], kids[kids.length - 1].span[1]];
		return info;
	})(root);
	let maxDepth = 0;
	nodes.forEach((v) => {
		maxDepth = Math.max(maxDepth, v.depth);
	});
	nodes.forEach((v) => {
		if (!v.collapsed) return;
		let mx = v.depth, mn = Infinity;
		(function rec(n, d) {
			if (isTip(n)) {
				mx = Math.max(mx, d);
				mn = Math.min(mn, d);
				return;
			}
			n.children.forEach((c) => rec(c, d + (useLengths ? c.length || 0 : 1)));
		})(v.node, v.depth);
		v.cladeMaxDepth = mx;
		v.cladeMinDepth = mn;
		maxDepth = Math.max(maxDepth, mx);
	});
	if (branchLengths === "cladogram") {
		const height = /* @__PURE__ */ new Map();
		(function h(n) {
			if (nodes.get(n.id).tip) {
				height.set(n.id, 0);
				return 0;
			}
			const v = 1 + Math.max(...n.children.map(h));
			height.set(n.id, v);
			return v;
		})(root);
		const H = height.get(root.id);
		nodes.forEach((v, id) => {
			v.depth = rootEdge + (H - height.get(id));
			if (v.collapsed) v.cladeMaxDepth = v.cladeMinDepth = v.depth + 1;
		});
		maxDepth = rootEdge + H + ([...nodes.values()].some((v) => v.collapsed) ? 1 : 0);
	}
	return {
		nodes,
		tips,
		nSlots: cursor,
		maxDepth,
		useLengths,
		rootId: root.id
	};
}
function hasAnyLength(root) {
	let any = false;
	walk(root, (n, p) => {
		if (p && n.length > 0) any = true;
	});
	return any;
}
function unrootedLayout(root, opts = {}) {
	const { branchLengths = "lengths", daylight = 0 } = opts;
	const useLengths = branchLengths === "lengths" && hasAnyLength(root);
	const len = (n) => useLengths ? n.length || 0 : 1;
	const nt = /* @__PURE__ */ new Map();
	(function cnt(n) {
		const v = isTip(n) ? 1 : n.children.reduce((s, c) => s + cnt(c), 0);
		nt.set(n.id, v);
		return v;
	})(root);
	const total = nt.get(root.id);
	const xy = /* @__PURE__ */ new Map();
	const parentOf = /* @__PURE__ */ new Map();
	xy.set(root.id, [0, 0]);
	(function place(n, a0) {
		let a = a0;
		const [px, py] = xy.get(n.id);
		n.children.forEach((c) => {
			parentOf.set(c.id, n.id);
			const w = nt.get(c.id) / total * 2 * Math.PI;
			const mid = a + w / 2;
			xy.set(c.id, [px + len(c) * Math.cos(mid), py + len(c) * Math.sin(mid)]);
			place(c, a, a + w);
			a += w;
		});
	})(root, 0, 2 * Math.PI);
	for (let it = 0; it < daylight; it++) walk(root, (n) => {
		if (isTip(n)) return;
		const center = xy.get(n.id);
		const groups = n.children.map((c) => subtreeIds(c));
		if (parentOf.has(n.id)) {
			const inside = new Set(subtreeIds(n));
			groups.unshift([...xy.keys()].filter((id) => !inside.has(id)));
		}
		if (groups.length < 2) return;
		const arcs = groups.map((ids) => angularExtent(ids, center, xy));
		if (arcs.some((a) => !a)) return;
		const used = arcs.reduce((s, a) => s + a.width, 0);
		if (used >= 2 * Math.PI) return;
		const gap = (2 * Math.PI - used) / groups.length;
		let start = arcs[0].start + arcs[0].width + gap;
		for (let g = 1; g < groups.length; g++) {
			const delta = start - arcs[g].start;
			rotateIds(groups[g], center, delta, xy);
			start += arcs[g].width + gap;
		}
	});
	function subtreeIds(n) {
		const out = [];
		walk(n, (m) => out.push(m.id));
		return out;
	}
	return {
		xy,
		parentOf,
		useLengths
	};
}
function angularExtent(ids, [cx, cy], xy) {
	const angs = ids.map((id) => {
		const [x, y] = xy.get(id);
		return Math.atan2(y - cy, x - cx);
	}).filter((a, i) => {
		const [x, y] = xy.get(ids[i]);
		return Math.hypot(x - cx, y - cy) > 1e-12;
	}).map((a) => (a + 2 * Math.PI) % (2 * Math.PI)).sort((a, b) => a - b);
	if (!angs.length) return null;
	let bestGap = -1, bestIdx = 0;
	for (let i = 0; i < angs.length; i++) {
		const g = (i === angs.length - 1 ? angs[0] + 2 * Math.PI : angs[i + 1]) - angs[i];
		if (g > bestGap) {
			bestGap = g;
			bestIdx = i;
		}
	}
	return {
		start: angs[(bestIdx + 1) % angs.length],
		width: 2 * Math.PI - bestGap
	};
}
function rotateIds(ids, [cx, cy], delta, xy) {
	const c = Math.cos(delta), s = Math.sin(delta);
	ids.forEach((id) => {
		const [x, y] = xy.get(id);
		const dx = x - cx, dy = y - cy;
		xy.set(id, [cx + dx * c - dy * s, cy + dx * s + dy * c]);
	});
}
//#endregion
//#region src/core/scales.js
var SEQUENTIAL = {
	viridis: d3.interpolateViridis,
	magma: d3.interpolateMagma,
	inferno: d3.interpolateInferno,
	plasma: d3.interpolatePlasma,
	cividis: d3.interpolateCividis,
	turbo: d3.interpolateTurbo,
	Blues: d3.interpolateBlues,
	Greens: d3.interpolateGreens,
	Greys: d3.interpolateGreys,
	Oranges: d3.interpolateOranges,
	Purples: d3.interpolatePurples,
	Reds: d3.interpolateReds,
	YlOrRd: d3.interpolateYlOrRd,
	YlGnBu: d3.interpolateYlGnBu,
	RdBu: (t) => d3.interpolateRdBu(1 - t),
	BrBG: d3.interpolateBrBG,
	PiYG: d3.interpolatePiYG,
	PuOr: d3.interpolatePuOr,
	Spectral: (t) => d3.interpolateSpectral(1 - t)
};
var QUALITATIVE = {
	"Okabe-Ito": [
		"#E69F00",
		"#56B4E9",
		"#009E73",
		"#F0E442",
		"#0072B2",
		"#D55E00",
		"#CC79A7",
		"#000000"
	],
	Tableau: [
		"#4E79A7",
		"#F28E2B",
		"#E15759",
		"#76B7B2",
		"#59A14F",
		"#EDC948",
		"#B07AA1",
		"#FF9DA7",
		"#9C755F",
		"#BAB0AC"
	],
	Set2: d3.schemeSet2,
	Dark2: d3.schemeDark2,
	Set1: d3.schemeSet1,
	Paired: d3.schemePaired,
	Pastel1: d3.schemePastel1,
	Accent: d3.schemeAccent,
	Greyscale: [
		"#000000",
		"#555555",
		"#999999",
		"#CCCCCC",
		"#FFFFFF"
	]
};
var hex = (c) => {
	const x = d3.color(c);
	return x ? x.formatHex() : "#000000";
};
function makeColorScale(values, type, cfg = {}) {
	const na = cfg.na || "#D9D9D9";
	if (type === "continuous") {
		const log = !!cfg.log;
		const nums = values.filter((v) => v != null && !isNaN(v) && (!log || Number(v) > 0)).map(Number);
		let min = cfg.min ?? Math.min(...nums);
		let max = cfg.max ?? Math.max(...nums);
		if (!isFinite(min)) {
			min = log ? 1 : 0;
			max = log ? 10 : 1;
		}
		if (min === max) max = log ? min * 10 : min + 1;
		const tr = log ? (v) => Math.log10(v) : (v) => v;
		const a = tr(min), b = tr(max);
		const interp = SEQUENTIAL[cfg.palette || "viridis"] || SEQUENTIAL.viridis;
		const pos = (v) => Math.max(0, Math.min(1, (tr(Number(v)) - a) / (b - a)));
		const f = (v) => {
			if (v == null || isNaN(v) || log && Number(v) <= 0) return na;
			let t = pos(v);
			if (cfg.reverse) t = 1 - t;
			return hex(interp(t));
		};
		const decades = log ? Math.log10(max / min) : 0;
		const lead = (t) => Math.round(t / Math.pow(10, Math.floor(Math.log10(t) + 1e-9)));
		const ticks = log ? d3.scaleLog().domain([min, max]).ticks(6).filter((t) => t >= min * .999999999 && t <= max * 1.000000001 && (decades >= 1.6 ? lead(t) === 1 : [
			1,
			2,
			5
		].includes(lead(t)))) : d3.scaleLinear().domain([min, max]).nice(4).ticks(4).filter((t) => t >= min - 1e-12 && t <= max + 1e-12);
		return {
			type,
			fn: f,
			pos,
			min,
			max,
			log,
			palette: cfg.palette || "viridis",
			reverse: !!cfg.reverse,
			na,
			ticks: ticks.length > 6 ? ticks.filter((_, i) => i % Math.ceil(ticks.length / 5) === 0) : ticks
		};
	}
	const present = [];
	values.forEach((v) => {
		if (v != null && !present.includes(String(v))) present.push(String(v));
	});
	const levels = cfg.levels && cfg.levels.length ? cfg.levels.filter((l) => present.includes(l)).concat(present.filter((p) => !cfg.levels.includes(p))) : present.sort(naturalCompare);
	const pal = QUALITATIVE[cfg.palette || "Okabe-Ito"] || QUALITATIVE["Okabe-Ito"];
	const map = {};
	levels.forEach((l, i) => {
		map[l] = cfg.colors?.[l] || pal[i % pal.length];
	});
	return {
		type: "discrete",
		fn: (v) => v == null ? na : map[String(v)] || na,
		levels,
		map,
		palette: cfg.palette || "Okabe-Ito",
		na
	};
}
function naturalCompare(a, b) {
	return String(a).localeCompare(String(b), void 0, {
		numeric: true,
		sensitivity: "base"
	});
}
function fmt(v, digits = null) {
	if (v == null || isNaN(v)) return "";
	if (digits != null) return Number(v).toFixed(digits);
	const a = Math.abs(v);
	if (a === 0) return "0";
	if (a >= 1e6 || a < .001) return d3.format(".2~e")(v);
	if (a >= 1e3) return d3.format(",.0f")(v);
	return d3.format(".3~g")(v);
}
//#endregion
//#region src/core/metrics.js
var doc = null;
var cache = /* @__PURE__ */ new Map();
var FONTS = {
	Helvetica: {
		pdf: "helvetica",
		css: "Helvetica, Arial, sans-serif"
	},
	Times: {
		pdf: "times",
		css: "'Times New Roman', Times, serif"
	},
	Courier: {
		pdf: "courier",
		css: "'Courier New', Courier, monospace"
	}
};
function textWidth(text, size, family = "Helvetica", italic = false, bold = false) {
	if (!text) return 0;
	const key = family + (italic ? "i" : "") + (bold ? "b" : "") + "|" + text;
	let w = cache.get(key);
	if (w === void 0) {
		if (!doc) doc = new jsPDF({ unit: "pt" });
		const style = bold && italic ? "bolditalic" : bold ? "bold" : italic ? "italic" : "normal";
		doc.setFont((FONTS[family] || FONTS.Helvetica).pdf, style);
		w = doc.getStringUnitWidth(String(text));
		if (cache.size > 2e4) cache.clear();
		cache.set(key, w);
	}
	return w * size;
}
//#endregion
//#region src/core/asr.js
function branchLen(n, useLengths) {
	if (!useLengths) return 1;
	return n.length == null ? 0 : Math.max(0, n.length);
}
function discreteASR(root, tipStates, opts = {}) {
	const useLengths = opts.useLengths !== false;
	const states = opts.levels || [...new Set([...tipStates.values()].filter((v) => v != null).map(String))].sort();
	const K = states.length;
	if (K < 2) return null;
	const sIdx = new Map(states.map((s, i) => [s, i]));
	const height = treeHeight(root, useLengths) || 1;
	function P(t, q) {
		const e = Math.exp(-K * q * t);
		return {
			same: 1 / K + (K - 1) / K * e,
			diff: 1 / K - 1 / K * e
		};
	}
	const tipVec = (n) => {
		const v = new Float64Array(K);
		const st = tipStates.get(n.name);
		if (st == null || !sIdx.has(String(st))) v.fill(1);
		else v[sIdx.get(String(st))] = 1;
		return v;
	};
	function down(q) {
		const L = /* @__PURE__ */ new Map();
		let logScale = 0;
		(function rec(n) {
			if (isTip(n)) {
				L.set(n.id, tipVec(n));
				return;
			}
			const v = new Float64Array(K).fill(1);
			n.children.forEach((c) => {
				rec(c);
				const lc = L.get(c.id);
				const { same, diff } = P(branchLen(c, useLengths), q);
				const sum = lc.reduce((a, b) => a + b, 0);
				for (let s = 0; s < K; s++) v[s] *= same * lc[s] + diff * (sum - lc[s]);
			});
			const m = Math.max(...v);
			if (m > 0) {
				for (let s = 0; s < K; s++) v[s] /= m;
				logScale += Math.log(m);
			}
			L.set(n.id, v);
		})(root);
		const lik = L.get(root.id).reduce((a, b) => a + b, 0) / K;
		return {
			L,
			logLik: Math.log(lik) + logScale
		};
	}
	let a = Math.log(1e-4 / height), b = Math.log(50 / height);
	const g = (Math.sqrt(5) - 1) / 2;
	let c = b - g * (b - a), d = a + g * (b - a);
	let fc = -down(Math.exp(c)).logLik, fd = -down(Math.exp(d)).logLik;
	for (let it = 0; it < 60; it++) if (fc < fd) {
		b = d;
		d = c;
		fd = fc;
		c = b - g * (b - a);
		fc = -down(Math.exp(c)).logLik;
	} else {
		a = c;
		c = d;
		fc = fd;
		d = a + g * (b - a);
		fd = -down(Math.exp(d)).logLik;
	}
	const q = opts.rate ?? Math.exp((a + b) / 2);
	const { L, logLik } = down(q);
	const marg = /* @__PURE__ */ new Map();
	(function up(n, outside) {
		const ln = L.get(n.id);
		const m = new Float64Array(K);
		for (let s = 0; s < K; s++) m[s] = outside[s] * ln[s];
		normalise(m);
		marg.set(n.id, m);
		if (isTip(n)) return;
		const contrib = n.children.map((c) => {
			const lc = L.get(c.id);
			const { same, diff } = P(branchLen(c, useLengths), q);
			const sum = lc.reduce((x, y) => x + y, 0);
			const v = new Float64Array(K);
			for (let s = 0; s < K; s++) v[s] = same * lc[s] + diff * (sum - lc[s]);
			return v;
		});
		n.children.forEach((c, ci) => {
			const ex = new Float64Array(K);
			for (let s = 0; s < K; s++) {
				let p = outside[s];
				contrib.forEach((v, j) => {
					if (j !== ci) p *= v[s];
				});
				ex[s] = p;
			}
			normalise(ex);
			const { same, diff } = P(branchLen(c, useLengths), q);
			const sum = ex.reduce((x, y) => x + y, 0);
			const msg = new Float64Array(K);
			for (let s = 0; s < K; s++) msg[s] = same * ex[s] + diff * (sum - ex[s]);
			up(c, msg);
		});
	})(root, new Float64Array(K).fill(1 / K));
	return {
		type: "discrete",
		states,
		rate: q,
		logLik,
		probs: marg
	};
}
function normalise(v) {
	const s = v.reduce((a, b) => a + b, 0);
	if (s > 0) for (let i = 0; i < v.length; i++) v[i] /= s;
}
function treeHeight(root, useLengths) {
	let mx = 0;
	(function rec(n, d) {
		if (isTip(n)) mx = Math.max(mx, d);
		else n.children.forEach((c) => rec(c, d + branchLen(c, useLengths)));
	})(root, 0);
	return mx;
}
function continuousASR(root, tipValues, opts = {}) {
	const useLengths = opts.useLengths !== false;
	const EPS = 1e-12;
	const down = /* @__PURE__ */ new Map();
	(function rec(n) {
		if (isTip(n)) {
			const x = tipValues.get(n.name);
			down.set(n.id, x == null || isNaN(x) ? {
				m: NaN,
				v: Infinity
			} : {
				m: Number(x),
				v: 0
			});
			return;
		}
		let sw = 0, swm = 0;
		n.children.forEach((c) => {
			rec(c);
			const dc = down.get(c.id);
			const w = 1 / Math.max(EPS, dc.v + branchLen(c, useLengths));
			if (isFinite(dc.v)) {
				sw += w;
				swm += w * dc.m;
			}
		});
		down.set(n.id, sw > 0 ? {
			m: swm / sw,
			v: 1 / sw
		} : {
			m: NaN,
			v: Infinity
		});
	})(root);
	const est = /* @__PURE__ */ new Map();
	(function up(n, outside) {
		const d = down.get(n.id);
		const parts = [d, outside].filter((p) => isFinite(p.v));
		if (!parts.length) est.set(n.id, NaN);
		else {
			let sw = 0, swm = 0;
			parts.forEach((p) => {
				const w = 1 / Math.max(EPS, p.v);
				sw += w;
				swm += w * p.m;
			});
			est.set(n.id, isTip(n) && isFinite(d.v) ? d.m : swm / sw);
		}
		if (isTip(n)) return;
		n.children.forEach((c, ci) => {
			let sw = 0, swm = 0;
			const add = (m, v) => {
				if (isFinite(v)) {
					const w = 1 / Math.max(EPS, v);
					sw += w;
					swm += w * m;
				}
			};
			add(outside.m, outside.v);
			n.children.forEach((o, oi) => {
				if (oi !== ci) {
					const dd = down.get(o.id);
					add(dd.m, dd.v + branchLen(o, useLengths));
				}
			});
			const atN = sw > 0 ? {
				m: swm / sw,
				v: 1 / sw
			} : {
				m: NaN,
				v: Infinity
			};
			up(c, {
				m: atN.m,
				v: atN.v + branchLen(c, useLengths)
			});
		});
	})(root, {
		m: NaN,
		v: Infinity
	});
	let min = Infinity, max = -Infinity;
	est.forEach((v) => {
		if (isFinite(v)) {
			min = Math.min(min, v);
			max = Math.max(max, v);
		}
	});
	return {
		type: "continuous",
		values: est,
		min,
		max
	};
}
//#endregion
//#region src/core/geo.js
var GEO = {
	era: [
		[
			"Cenozoic",
			"Cz",
			66,
			0,
			"#F2F91D"
		],
		[
			"Mesozoic",
			"Mz",
			251.902,
			66,
			"#67C5CA"
		],
		[
			"Paleozoic",
			"Pz",
			538.8,
			251.902,
			"#99C08D"
		]
	],
	period: [
		[
			"Quaternary",
			"Q",
			2.58,
			0,
			"#F9F97F"
		],
		[
			"Neogene",
			"N",
			23.03,
			2.58,
			"#FFE619"
		],
		[
			"Paleogene",
			"Pg",
			66,
			23.03,
			"#FD9A52"
		],
		[
			"Cretaceous",
			"K",
			145,
			66,
			"#7FC64E"
		],
		[
			"Jurassic",
			"J",
			201.4,
			145,
			"#34B2C9"
		],
		[
			"Triassic",
			"Tr",
			251.902,
			201.4,
			"#812B92"
		],
		[
			"Permian",
			"P",
			298.9,
			251.902,
			"#F04028"
		],
		[
			"Carboniferous",
			"C",
			358.9,
			298.9,
			"#67A599"
		],
		[
			"Devonian",
			"D",
			419.2,
			358.9,
			"#CB8C37"
		],
		[
			"Silurian",
			"S",
			443.8,
			419.2,
			"#B3E1B6"
		],
		[
			"Ordovician",
			"O",
			485.4,
			443.8,
			"#009270"
		],
		[
			"Cambrian",
			"Cm",
			538.8,
			485.4,
			"#7FA056"
		]
	],
	epoch: [
		[
			"Holocene",
			"Hol",
			.0117,
			0,
			"#FEF2E0"
		],
		[
			"Pleistocene",
			"Ple",
			2.58,
			.0117,
			"#FFF2AE"
		],
		[
			"Pliocene",
			"Pli",
			5.333,
			2.58,
			"#FFFF99"
		],
		[
			"Miocene",
			"Mio",
			23.03,
			5.333,
			"#FFFF00"
		],
		[
			"Oligocene",
			"Oli",
			33.9,
			23.03,
			"#FEC07A"
		],
		[
			"Eocene",
			"Eoc",
			56,
			33.9,
			"#FDB46C"
		],
		[
			"Paleocene",
			"Pal",
			66,
			56,
			"#FDA75F"
		],
		[
			"Late Cretaceous",
			"K2",
			100.5,
			66,
			"#A6D84A"
		],
		[
			"Early Cretaceous",
			"K1",
			145,
			100.5,
			"#8CCD57"
		],
		[
			"Late Jurassic",
			"J3",
			161.5,
			145,
			"#B3E3EE"
		],
		[
			"Middle Jurassic",
			"J2",
			174.7,
			161.5,
			"#80CFD8"
		],
		[
			"Early Jurassic",
			"J1",
			201.4,
			174.7,
			"#42AED0"
		],
		[
			"Late Triassic",
			"T3",
			237,
			201.4,
			"#BD8CC3"
		],
		[
			"Middle Triassic",
			"T2",
			247.2,
			237,
			"#B168B1"
		],
		[
			"Early Triassic",
			"T1",
			251.902,
			247.2,
			"#A05DA5"
		],
		[
			"Lopingian",
			"P3",
			259.51,
			251.902,
			"#FBA794"
		],
		[
			"Guadalupian",
			"P2",
			274.4,
			259.51,
			"#FB745C"
		],
		[
			"Cisuralian",
			"P1",
			298.9,
			274.4,
			"#EF5845"
		]
	]
};
//#endregion
//#region src/core/render.js
var PT_PER_MM = 72 / 25.4;
var DEG = Math.PI / 180;
var r2 = (v) => Math.round(v * 100) / 100;
function idFactory() {
	const used = /* @__PURE__ */ new Set();
	return (name) => {
		let base = String(name).replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "group";
		if (/^[0-9-]/.test(base)) base = "g-" + base;
		let id = base, k = 2;
		while (used.has(id)) id = `${base}_${k++}`;
		used.add(id);
		return id;
	};
}
var el = (t, a = {}, c = null, text = null) => ({
	t,
	a,
	c,
	text
});
function joinTipData(tree, table) {
	const map = /* @__PURE__ */ new Map();
	if (!table) return {
		map,
		matched: 0,
		total: 0,
		unmatched: []
	};
	const norm = (s) => String(s).trim().toLowerCase().replace(/[\s_]+/g, "_").replace(/^['"]|['"]$/g, "");
	const byNorm = /* @__PURE__ */ new Map();
	table.rows.forEach((r) => {
		const k = r[table.key];
		if (k != null) byNorm.set(norm(k), r);
	});
	let total = 0;
	let matched = 0;
	const used = /* @__PURE__ */ new Set();
	walk(tree, (n) => {
		if (!isTip(n)) return;
		total++;
		const r = byNorm.get(norm(n.name));
		if (r) {
			map.set(n.name, r);
			matched++;
			used.add(norm(n.name));
		}
	});
	const unmatched = table.rows.map((r) => r[table.key]).filter((k) => k != null && !used.has(norm(k)));
	return {
		map,
		matched,
		total,
		unmatched
	};
}
function columnInfo(table, name) {
	return table?.columns.find((c) => c.name === name) || null;
}
function renderFigure({ tree, table, spec, asrCache = /* @__PURE__ */ new Map() }) {
	const S = spec;
	const font = S.font.family in FONTS ? S.font.family : "Helvetica";
	const baseSize = S.font.size;
	const css = FONTS[font].css;
	const mkId = idFactory();
	const join = joinTipData(tree, table);
	const layers = S.layers.filter((l) => l.visible);
	const L = (type) => layers.filter((l) => l.type === type);
	const lay = S.layout;
	const type = lay.type;
	const polar = type === "circular" || type === "fan";
	const unrooted = type === "unrooted" || type === "daylight";
	const dir = polar || unrooted ? "right" : lay.direction || "right";
	const vertical = dir === "down" || dir === "up";
	const tf = (size, { italic = false, bold = false, color = "#000000", anchor = "start" } = {}) => ({
		"font-family": css,
		"font-size": r2(size),
		...italic ? { "font-style": "italic" } : {},
		...bold ? { "font-weight": "bold" } : {},
		fill: hex(color),
		"text-anchor": anchor
	});
	const scaleCache = /* @__PURE__ */ new Map();
	const legendReq = /* @__PURE__ */ new Map();
	function scaleFor(column, { forceType } = {}) {
		const key = column + "|" + (forceType || "");
		if (scaleCache.has(key)) return scaleCache.get(key);
		const info = columnInfo(table, column);
		if (!info) return null;
		const sc = makeColorScale([...join.map.values()].map((r) => r[column]), forceType || info.type, S.scales[column] || {});
		sc.title = column;
		scaleCache.set(key, sc);
		return sc;
	}
	function wantLegend(key, desc) {
		if (!legendReq.has(key)) legendReq.set(key, desc);
	}
	function asrFor(column) {
		const info = columnInfo(table, column);
		if (!info) return null;
		const ck = column + "|" + lay.branchLengths + "|" + (S.scales[column]?.log ? "log" : "") + "|" + treeKey(tree);
		if (asrCache.has(ck)) return asrCache.get(ck);
		const vals = /* @__PURE__ */ new Map();
		const logT = info.type === "continuous" && S.scales[column]?.log;
		join.map.forEach((r, name) => vals.set(name, logT ? r[column] > 0 ? Math.log10(r[column]) : null : r[column]));
		const useLengths = lay.branchLengths === "lengths";
		let res = null;
		try {
			if (info.type === "continuous") res = continuousASR(tree, vals, { useLengths });
			else res = discreteASR(tree, vals, {
				useLengths,
				levels: scaleFor(column)?.levels
			});
		} catch {
			res = null;
		}
		asrCache.set(ck, res);
		return res;
	}
	const collapsed = new Set(Object.keys(S.collapsed || {}).map(Number));
	const scaled = new Map(Object.entries(S.scaled || {}).map(([k, v]) => [Number(k), v]));
	const geo = computeLayout(tree, {
		branchLengths: lay.branchLengths,
		collapsed,
		collapseSlots: lay.collapseSlots || 2,
		scale: scaled,
		rootEdge: 0
	});
	let rootEdgeUnits = lay.rootEdge && tree.length ? lay.branchLengths === "lengths" ? tree.length : .5 : 0;
	const hpdKey = (() => {
		const l = L("hpd")[0];
		if (!l) return null;
		if (l.key !== "auto") return l.key;
		const keys = /* @__PURE__ */ new Set();
		walk(tree, (n) => n.annotations && Object.keys(n.annotations).forEach((k) => keys.add(k)));
		return [...keys].find((k) => /height.*95.*HPD/i.test(k)) || [...keys].find((k) => /95.*HPD/i.test(k)) || null;
	})();
	let preRoot = 0;
	if (hpdKey && geo.useLengths) {
		let mx = 0;
		walk(tree, (n) => {
			const v = n.annotations?.[hpdKey];
			if (Array.isArray(v)) mx = Math.max(mx, Number(v[1]) || 0);
		});
		preRoot = Math.max(0, mx - geo.maxDepth);
	}
	const drawRootEdge = rootEdgeUnits;
	rootEdgeUnits += preRoot;
	if (rootEdgeUnits) geo.nodes.forEach((v) => {
		v.depth += rootEdgeUnits;
		if (v.collapsed) {
			v.cladeMaxDepth += rootEdgeUnits;
			v.cladeMinDepth += rootEdgeUnits;
		}
	});
	const maxDepth = geo.maxDepth + rootEdgeUnits || 1;
	const nSlots = geo.nSlots || 1;
	const tipLayer = L("tipLabels")[0] || null;
	const tipFont = tipLayer?.fontSize || baseSize;
	const tipText = /* @__PURE__ */ new Map();
	geo.tips.forEach((t) => {
		let s;
		if (t.collapsed) s = S.collapsed[t.node.id]?.label || t.node.name || `${descendantTips(t.node).length} tips`;
		else if (tipLayer?.labelColumn && join.map.get(t.node.name)?.[tipLayer.labelColumn] != null) s = String(join.map.get(t.node.name)[tipLayer.labelColumn]);
		else s = t.node.name || "";
		if (tipLayer?.underscores) s = s.replace(/_/g, " ");
		tipText.set(t.node.id, s);
	});
	const tipW = /* @__PURE__ */ new Map();
	geo.tips.forEach((t) => tipW.set(t.node.id, tipLayer ? textWidth(tipText.get(t.node.id), tipFont, font, tipLayer.italic && !t.collapsed, tipLayer.bold) : 0));
	const maxTipW = Math.max(0, ...tipW.values());
	const labelOffset = tipLayer ? tipLayer.offset : 0;
	const trackSpecs = layers.filter((l) => [
		"heatmap",
		"bars",
		"dots"
	].includes(l.type)).map((l) => {
		if (l.type === "heatmap") {
			const cols = l.columns.filter((c) => columnInfo(table, c));
			return {
				layer: l,
				width: cols.length * l.cellWidth + Math.max(0, cols.length - 1) * l.gap,
				offset: l.offset,
				cols
			};
		}
		return {
			layer: l,
			width: columnInfo(table, l.column) ? l.width : 0,
			offset: l.offset
		};
	}).filter((t) => t.width > 0);
	const tracksW = trackSpecs.reduce((s, t) => s + t.offset + t.width, 0);
	const cladeLayers = L("cladeLabel").map((l) => {
		let span = null;
		if (l.tips && l.tips.length >= 1) {
			const ps = l.tips.map((nm) => geo.tips.find((t) => t.node.name === nm)).filter(Boolean);
			if (ps.length) span = [Math.min(...ps.map((p) => p.span[0])), Math.max(...ps.map((p) => p.span[1]))];
		} else if (l.nodeId != null && geo.nodes.has(l.nodeId)) span = geo.nodes.get(l.nodeId).span;
		return span ? {
			layer: l,
			span,
			size: l.fontSize || baseSize
		} : null;
	}).filter(Boolean);
	cladeLayers.sort((a, b) => a.span[1] - a.span[0] - (b.span[1] - b.span[0]));
	const levels = [];
	cladeLayers.forEach((c) => {
		if (c.layer.level !== "auto" && Number.isFinite(Number(c.layer.level))) c.level = Number(c.layer.level);
		else {
			let lv = 0;
			while ((levels[lv] || []).some((o) => !(c.span[1] <= o[0] + 1e-9 || c.span[0] >= o[1] - 1e-9))) lv++;
			c.level = lv;
		}
		(levels[c.level] = levels[c.level] || []).push(c.span);
	});
	const nLevels = cladeLayers.length ? Math.max(...cladeLayers.map((c) => c.level)) + 1 : 0;
	const levelW = [];
	for (let k = 0; k < nLevels; k++) {
		const cs = cladeLayers.filter((c) => c.level === k);
		levelW[k] = Math.max(...cs.map((c) => c.layer.offset + c.layer.barWidth + c.layer.textOffset + (c.layer.rotate ? c.size * 1.2 : textWidth(c.layer.text, c.size, font, c.layer.italic, c.layer.bold))));
	}
	const cladeW = levelW.reduce((s, w) => s + w, 0);
	const legendFont = S.legend.fontSize || baseSize;
	prescanScales();
	function prescanScales() {
		if (tipLayer?.colorBy) {
			const sc = scaleFor(tipLayer.colorBy);
			if (sc) wantLegend("col:" + tipLayer.colorBy, {
				scale: sc,
				shape: "square"
			});
		}
		L("tipPoints").concat(L("nodePoints")).forEach((l) => {
			if (l.colorBy) {
				const sc = scaleFor(l.colorBy);
				if (sc) wantLegend("col:" + l.colorBy, {
					scale: sc,
					shape: l.shape
				});
			}
		});
		trackSpecs.forEach((t) => {
			if (t.layer.type === "heatmap") t.cols.forEach((c) => {
				const sc = scaleFor(c);
				if (sc) wantLegend("col:" + c, {
					scale: sc,
					shape: "square"
				});
			});
			else if (t.layer.colorBy) {
				const sc = scaleFor(t.layer.colorBy);
				if (sc) wantLegend("col:" + t.layer.colorBy, {
					scale: sc,
					shape: "square"
				});
			}
		});
		L("pies").forEach((l) => {
			const sc = l.column && scaleFor(l.column);
			if (sc && sc.type === "discrete") wantLegend("col:" + l.column, {
				scale: sc,
				shape: "circle"
			});
		});
		if (S.branches.colorMode === "asr" && S.branches.colorColumn) {
			const sc = scaleFor(S.branches.colorColumn);
			if (sc) wantLegend("col:" + S.branches.colorColumn, {
				scale: sc,
				shape: "line"
			});
		}
		if (S.branches.colorMode === "annotation" && S.branches.colorAnnotation) {
			const vals = [];
			walk(tree, (n) => vals.push(n.annotations?.[S.branches.colorAnnotation]));
			const nums = vals.filter((v) => v != null);
			const typ = nums.length && nums.every((v) => typeof v === "number") ? "continuous" : "discrete";
			const sc = makeColorScale(vals.filter((v) => !Array.isArray(v)), typ, S.scales["@" + S.branches.colorAnnotation] || {});
			sc.title = S.branches.colorAnnotation;
			scaleCache.set("@ann", sc);
			wantLegend("ann", {
				scale: sc,
				shape: "line"
			});
		}
		L("supportSymbols").forEach((l) => {
			if (l.legend) wantLegend("support:" + l.id, {
				custom: "support",
				layer: l
			});
		});
		L("highlight").forEach((l) => {
			if (l.legend && l.label) wantLegend("hl:" + l.id, {
				custom: "highlight",
				layer: l
			});
		});
	}
	const legendBlocks = [...legendReq.values()].map((d) => buildLegend(d));
	const showLegend = S.legend.show && legendBlocks.length > 0;
	const legendPos = S.legend.position;
	const legendGap = 10;
	const legendColW = showLegend ? Math.max(...legendBlocks.map((b) => b.w)) : 0;
	const W = S.page.widthMM * PT_PER_MM;
	const m = S.page.margin;
	const axisLayer = L("timeAxis")[0] || null;
	const scaleBarLayer = L("scaleBar")[0] || null;
	const geoLayer = L("geoScale")[0] || null;
	const heatColnameH = cartesianColnameExtent();
	function cartesianColnameExtent() {
		let h = 0;
		if (vertical || polar || unrooted) return 0;
		trackSpecs.forEach((t) => {
			if (t.layer.type === "heatmap" && t.layer.colnames) {
				const w = Math.max(0, ...t.cols.map((c) => textWidth(c, baseSize, font)));
				const a = (t.layer.colnameAngle || 0) * DEG;
				h = Math.max(h, Math.abs(Math.sin(a)) * w + Math.abs(Math.cos(a)) * baseSize + 3);
			}
			if ((t.layer.type === "bars" || t.layer.type === "dots") && (t.layer.axis || t.layer.title)) h = Math.max(h, baseSize * (t.layer.axis && t.layer.title ? 2.6 : 1.5) + 4);
		});
		return h;
	}
	let contentW = W - 2 * m - (showLegend && legendPos === "right" ? legendColW + legendGap : 0);
	const axisH = !polar && !unrooted && axisLayer ? baseSize * (axisLayer.label ? 3.2 : 2) + 4 : 0;
	const geoH = !polar && !unrooted && geoLayer ? geoLayer.levels.length * geoLayer.height + 2 : 0;
	const sbH = !polar && scaleBarLayer && !axisLayer ? baseSize * 2.2 + 4 : 0;
	const tipSlotPt = lay.tipSpacing || Math.max(tipFont * 1.25, 2);
	let H, cs;
	const outer = (tipLayer ? labelOffset + maxTipW : 0) + tracksW + cladeW + 2;
	if (polar) {
		const span = (type === "circular" ? 360 : 360 - (lay.openAngle || 0)) * DEG;
		const gapFrac = type === "circular" ? 0 : 0;
		const start = (lay.rotation || 0) * DEG + (type === "fan" ? (lay.openAngle || 0) * DEG / 2 : 0);
		const pts = [[0, 0]];
		for (let k = 0; k <= 180; k++) {
			const th = start + span * k / 180;
			pts.push([Math.cos(th), -Math.sin(th)]);
		}
		const bx = d3.extent(pts, (p) => p[0]), by = d3.extent(pts, (p) => p[1]);
		const bw = bx[1] - bx[0], bh = by[1] - by[0];
		let contentH;
		if (S.page.heightMM) contentH = S.page.heightMM * PT_PER_MM - 2 * m - (showLegend && legendPos === "bottom" ? 0 : 0);
		let Rt = contentW / bw;
		if (contentH) Rt = Math.min(Rt, contentH / bh);
		const Rinner = Rt - outer;
		const r0 = Rinner * (lay.innerRadius || 0);
		const uTree = Math.max(10, Rinner - r0);
		const usedH = Rt * bh;
		cs = {
			kind: "polar",
			cx: m + -bx[0] * Rt + (contentW - bw * Rt) / 2,
			cy: m + -by[0] * Rt,
			r0,
			kx: uTree / maxDepth,
			start,
			span,
			gapFrac,
			uTree
		};
		H = contentH ? contentH + 2 * m : usedH + 2 * m;
		cs.contentBottom = m + usedH;
	} else if (unrooted) {
		const ul = unrootedLayout(tree, {
			branchLengths: lay.branchLengths,
			daylight: type === "daylight" ? lay.daylight || 3 : 0
		});
		const xs = [...ul.xy.values()];
		const ex = d3.extent(xs, (p) => p[0]), ey = d3.extent(xs, (p) => p[1]);
		const pad = (tipLayer ? labelOffset + maxTipW : 0) + 4;
		const bw = ex[1] - ex[0] || 1, bh = ey[1] - ey[0] || 1;
		let s = (contentW - 2 * pad) / bw;
		if (S.page.heightMM) s = Math.min(s, (S.page.heightMM * PT_PER_MM - 2 * m - 2 * pad) / bh);
		const usedH = bh * s + 2 * pad;
		H = S.page.heightMM ? S.page.heightMM * PT_PER_MM : usedH + 2 * m + sbH;
		const ox = m + pad - ex[0] * s + (contentW - 2 * pad - bw * s) / 2;
		const oy = m + pad - ey[0] * s;
		cs = {
			kind: "free",
			xy: ul.xy,
			parentOf: ul.parentOf,
			s,
			ox,
			oy,
			contentBottom: m + usedH
		};
	} else {
		const bottomExtra = Math.max(heatColnameH, axisH + geoH) + sbH;
		if (!vertical) {
			const availU = contentW - tracksW - cladeW;
			let kx = Infinity;
			if (tipLayer && tipLayer.align) kx = (availU - labelOffset - maxTipW) / maxDepth;
			else geo.tips.forEach((t) => {
				const d = t.collapsed ? t.cladeMaxDepth : t.depth;
				const need = tipLayer ? labelOffset + tipW.get(t.node.id) : 0;
				if (d > 0) kx = Math.min(kx, (availU - need) / d);
			});
			if (!isFinite(kx) || kx <= 0) kx = Math.max(1, availU * .3 / maxDepth);
			let ky;
			if (S.page.heightMM) ky = (S.page.heightMM * PT_PER_MM - 2 * m - bottomExtra - (showLegend && legendPos === "bottom" ? legendRowH() : 0)) / nSlots;
			else ky = tipSlotPt;
			const treeH = ky * nSlots;
			H = S.page.heightMM ? S.page.heightMM * PT_PER_MM : treeH + bottomExtra + 2 * m + (showLegend && legendPos === "bottom" ? legendRowH() + legendGap : 0);
			if (showLegend && legendPos === "right") H = Math.max(H, legendStackH() + 2 * m);
			cs = {
				kind: "cart",
				dir,
				kx,
				ky,
				x0: m,
				y0: m,
				uSpan: contentW,
				treeH,
				contentBottom: m + treeH
			};
		} else {
			const treeW = contentW;
			const ky = treeW / nSlots;
			const availU = S.page.heightMM ? S.page.heightMM * PT_PER_MM - 2 * m - bottomExtra - (showLegend && legendPos === "bottom" ? legendRowH() + legendGap : 0) : Math.max(120, treeW * .55);
			const uTree = availU - (tipLayer ? labelOffset + maxTipW : 0) - tracksW - cladeW;
			const kx = Math.max(1, uTree) / maxDepth;
			const uSpan = availU;
			H = S.page.heightMM ? S.page.heightMM * PT_PER_MM : uSpan + bottomExtra + 2 * m + (showLegend && legendPos === "bottom" ? legendRowH() + legendGap : 0);
			cs = {
				kind: "cart",
				dir,
				kx,
				ky,
				x0: m,
				y0: m,
				uSpan,
				treeH: treeW,
				contentBottom: m + uSpan
			};
		}
	}
	function legendStackH() {
		return legendBlocks.reduce((s, b) => s + b.h + 8, 0);
	}
	function legendRowH() {
		return Math.max(0, ...legendBlocks.map((b) => b.h));
	}
	function P(u, p) {
		if (cs.kind === "polar") {
			const th = angleOf(p);
			const r = cs.r0 + u;
			return [cs.cx + r * Math.cos(th), cs.cy - r * Math.sin(th)];
		}
		const v = p * cs.ky;
		switch (cs.dir) {
			case "left": return [cs.x0 + cs.uSpan - u, cs.y0 + v];
			case "down": return [cs.x0 + v, cs.y0 + u];
			case "up": return [cs.x0 + v, cs.y0 + cs.uSpan - u];
			default: return [cs.x0 + u, cs.y0 + v];
		}
	}
	const angleOf = (p) => cs.start + p / nSlots * cs.span;
	const U = (depth) => depth * cs.kx;
	const pt = (xy) => `${r2(xy[0])},${r2(xy[1])}`;
	const freeXY = (id) => {
		const [x, y] = cs.xy.get(id);
		return [cs.ox + x * cs.s, cs.oy + y * cs.s];
	};
	function nodeXY(id) {
		if (cs.kind === "free") return freeXY(id);
		const n = geo.nodes.get(id);
		return P(U(n.depth), n.pos);
	}
	function arcTo(u, pa, pb) {
		if (cs.kind !== "polar") return "L" + pt(P(u, pb));
		const r = cs.r0 + u;
		const a0 = angleOf(pa), a1 = angleOf(pb);
		if (r < 1e-6) return "L" + pt(P(u, pb));
		const large = Math.abs(a1 - a0) > Math.PI ? 1 : 0;
		const sweep = a1 > a0 ? 0 : 1;
		return `A${r2(r)},${r2(r)} 0 ${large} ${sweep} ${pt(P(u, pb))}`;
	}
	function bandPath(u1, u2, pa, pb, radius = 0) {
		if (cs.kind === "polar") return "M" + pt(P(u1, pa)) + arcTo(u1, pa, pb) + "L" + pt(P(u2, pb)) + arcTo(u2, pb, pa) + "Z";
		const [xa, ya] = P(u1, pa), [xb, yb] = P(u2, pb);
		const x = Math.min(xa, xb), y = Math.min(ya, yb), w = Math.abs(xb - xa), h = Math.abs(yb - ya);
		if (radius > 0) {
			const rr = Math.min(radius, w / 2, h / 2);
			return `M${r2(x + rr)},${r2(y)}H${r2(x + w - rr)}Q${r2(x + w)},${r2(y)} ${r2(x + w)},${r2(y + rr)}V${r2(y + h - rr)}Q${r2(x + w)},${r2(y + h)} ${r2(x + w - rr)},${r2(y + h)}H${r2(x + rr)}Q${r2(x)},${r2(y + h)} ${r2(x)},${r2(y + h - rr)}V${r2(y + rr)}Q${r2(x)},${r2(y)} ${r2(x + rr)},${r2(y)}Z`;
		}
		return `M${r2(x)},${r2(y)}H${r2(x + w)}V${r2(y + h)}H${r2(x)}Z`;
	}
	function textOut(u, p, str, style, extra = {}) {
		const size = Number(style["font-size"]);
		if (cs.kind === "polar") {
			const th = angleOf(p);
			const [x, y] = P(u, p);
			let rot = -th / DEG;
			let anchor = "start";
			if (Math.cos(th) < -1e-9) {
				rot += 180;
				anchor = "end";
			}
			return el("text", {
				x: r2(x),
				y: r2(y + size * .35),
				...style,
				"text-anchor": anchor,
				transform: `rotate(${r2(rot)} ${r2(x)} ${r2(y)})`,
				...extra
			}, null, str);
		}
		const [x, y] = P(u, p);
		switch (cs.dir) {
			case "left": return el("text", {
				x: r2(x),
				y: r2(y + size * .35),
				...style,
				"text-anchor": "end",
				...extra
			}, null, str);
			case "down": return el("text", {
				x: r2(x),
				y: r2(y),
				...style,
				"text-anchor": "start",
				transform: `rotate(90 ${r2(x)} ${r2(y)})`,
				dy: void 0,
				...extra,
				...shift(x, y, size, 90)
			}, null, str);
			case "up": return el("text", {
				x: r2(x),
				y: r2(y),
				...style,
				"text-anchor": "start",
				transform: `rotate(-90 ${r2(x)} ${r2(y)})`,
				...extra,
				...shift(x, y, size, -90)
			}, null, str);
			default: return el("text", {
				x: r2(x),
				y: r2(y + size * .35),
				...style,
				"text-anchor": "start",
				...extra
			}, null, str);
		}
	}
	function shift(x, y, size, deg) {
		const a = deg * DEG;
		const off = size * .35;
		return {
			x: r2(x - Math.sin(a) * off),
			y: r2(y + Math.cos(a) * off),
			transform: `rotate(${deg} ${r2(x - Math.sin(a) * off)} ${r2(y + Math.cos(a) * off)})`
		};
	}
	function textAlong(u, p, str, style, { rotate = false } = {}) {
		const size = Number(style["font-size"]);
		const [x, y] = P(u, p);
		if (cs.kind === "polar") {
			const th = angleOf(p);
			if (rotate) {
				let rot = -th / DEG + 90;
				if (Math.sin(th) < 0) {
					rot -= 180;
					const [xx, yy] = P(u + size * .75, p);
					return el("text", {
						x: r2(xx),
						y: r2(yy),
						...style,
						"text-anchor": "middle",
						transform: `rotate(${r2(rot)} ${r2(xx)} ${r2(yy)})`
					}, null, str);
				}
				return el("text", {
					x: r2(x),
					y: r2(y),
					...style,
					"text-anchor": "middle",
					transform: `rotate(${r2(rot)} ${r2(x)} ${r2(y)})`
				}, null, str);
			}
			return textOut(u, p, str, style);
		}
		if (cs.dir === "right" || cs.dir === "left") {
			if (rotate) {
				const deg = cs.dir === "right" ? 90 : -90;
				return el("text", {
					...style,
					"text-anchor": "middle",
					...shiftCentered(x, y, deg, size, cs.dir === "right" ? 1 : -1)
				}, null, str);
			}
			return el("text", {
				x: r2(x),
				y: r2(y + size * .35),
				...style,
				"text-anchor": cs.dir === "right" ? "start" : "end"
			}, null, str);
		}
		if (rotate) return textOut(u, p, str, style);
		return el("text", {
			x: r2(x),
			y: r2(cs.dir === "down" ? y + size * .9 : y - size * .2),
			...style,
			"text-anchor": "middle"
		}, null, str);
	}
	function shiftCentered(x, y, deg, size, sgn) {
		const xx = x + sgn * size * .8;
		return {
			x: r2(xx),
			y: r2(y),
			transform: `rotate(${deg} ${r2(xx)} ${r2(y)})`
		};
	}
	const br = S.branches;
	const edgeColor = /* @__PURE__ */ new Map();
	const edgeGradient = /* @__PURE__ */ new Map();
	let branchASR = null;
	if (br.colorMode === "asr" && br.colorColumn) {
		branchASR = asrFor(br.colorColumn);
		const sc = scaleFor(br.colorColumn);
		if (branchASR && sc) if (branchASR.type === "continuous") {
			const isLog = !!S.scales[br.colorColumn]?.log;
			const back = (v) => isLog ? Math.pow(10, v) : v;
			const csc = makeColorScale([
				back(branchASR.min),
				back(branchASR.max),
				...[...join.map.values()].map((r) => r[br.colorColumn])
			], "continuous", S.scales[br.colorColumn] || {});
			csc.title = br.colorColumn;
			legendReq.set("col:" + br.colorColumn, {
				scale: csc,
				shape: "line"
			});
			walk(tree, (n, p) => {
				if (p) edgeGradient.set(n.id, [back(branchASR.values.get(p.id)), back(branchASR.values.get(n.id))]);
			});
			branchASR.scale = csc;
		} else walk(tree, (n, p) => {
			const probs = branchASR.probs.get(n.id);
			if (!probs) return;
			let best = 0;
			probs.forEach((v, i) => {
				if (v > probs[best]) best = i;
			});
			edgeColor.set(n.id, sc.fn(branchASR.states[best]));
			if (br.discreteStyle === "split" && p) {
				const pp = branchASR.probs.get(p.id);
				let pb = 0;
				pp.forEach((v, i) => {
					if (v > pp[pb]) pb = i;
				});
				edgeGradient.set(n.id, [
					"D",
					sc.fn(branchASR.states[pb]),
					sc.fn(branchASR.states[best])
				]);
			}
		});
	} else if (br.colorMode === "annotation" && br.colorAnnotation) {
		const sc = scaleCache.get("@ann");
		walk(tree, (n) => {
			const v = n.annotations?.[br.colorAnnotation];
			if (v != null && !Array.isArray(v)) edgeColor.set(n.id, sc.fn(v));
		});
	}
	L("highlight").filter((h) => h.style === "branches" && geo.nodes.has(h.nodeId)).sort((a, b) => spanSize(b) - spanSize(a)).forEach((h) => {
		const n = geo.nodes.get(h.nodeId).node;
		walk(n, (d) => {
			edgeColor.set(d.id, hex(h.fill));
		});
	});
	function spanSize(h) {
		const s = geo.nodes.get(h.nodeId).span;
		return s[1] - s[0];
	}
	const lowSup = br.lowSupport?.enabled ? br.lowSupport : null;
	const supScaleMax = (() => {
		let mx = 0;
		walk(tree, (n) => {
			const s = supportOf(n, lowSup?.key || "auto");
			if (s != null) mx = Math.max(mx, s);
		});
		return mx;
	})();
	const isLow = (n) => {
		if (!lowSup || isTip(n)) return false;
		const s = supportOf(n, lowSup.key || "auto");
		if (s == null) return false;
		return s < (supScaleMax > 1.0001 && lowSup.threshold <= 1 ? lowSup.threshold * 100 : lowSup.threshold);
	};
	const root = [];
	const nodeMeta = /* @__PURE__ */ new Map();
	const bgGroup = [];
	let timeOf = null;
	let axisStartDepth = 0;
	if (axisLayer || geoLayer) {
		const age0 = axisLayer?.rootAge ?? maxDepth - rootEdgeUnits;
		const k = age0 / (maxDepth - rootEdgeUnits || 1);
		timeOf = (depth) => axisLayer?.mode === "distance" ? (depth - rootEdgeUnits) * k : age0 - (depth - rootEdgeUnits) * k;
		axisStartDepth = preRoot ? rootEdgeUnits - preRoot : rootEdgeUnits;
	}
	function depthAtTime(t) {
		const t0 = timeOf(rootEdgeUnits), t1 = timeOf(maxDepth);
		return rootEdgeUnits + (t - t0) / (t1 - t0 || 1) * (maxDepth - rootEdgeUnits);
	}
	const pFirst = 0, pLast = nSlots;
	if (timeOf && cs.kind !== "free") {
		const t0 = timeOf(axisStartDepth), t1 = timeOf(maxDepth);
		const ticks = d3.scaleLinear().domain([Math.min(t0, t1), Math.max(t0, t1)]).nice(axisLayer?.ticks || 5).ticks(axisLayer?.ticks || 5).filter((t) => t >= Math.min(t0, t1) - 1e-9 && t <= Math.max(t0, t1) + 1e-9);
		if (axisLayer && axisLayer.grid !== "none") {
			const g = [];
			if (axisLayer.grid === "bands") {
				const sorted = [...ticks].sort((a, b) => depthAtTime(a) - depthAtTime(b));
				for (let i = 0; i < sorted.length - 1; i += 2) g.push(el("path", {
					d: bandPath(U(depthAtTime(sorted[i])), U(depthAtTime(sorted[i + 1])), pFirst, pLast),
					fill: hex(axisLayer.gridColor),
					stroke: "none",
					"fill-opacity": .5
				}));
			} else ticks.forEach((t) => {
				const u = U(depthAtTime(t));
				g.push(el("path", {
					d: "M" + pt(P(u, pFirst)) + arcTo(u, pFirst, pLast),
					fill: "none",
					stroke: hex(axisLayer.gridColor),
					"stroke-width": .4,
					...axisLayer.grid === "dashed" ? { "stroke-dasharray": "2 2" } : {}
				}));
			});
			bgGroup.push(el("g", { id: mkId("time-grid") }, g));
		}
		if (geoLayer && geoLayer.bands && axisLayer?.mode !== "distance") {
			const lvl = geoLayer.levels[geoLayer.levels.length - 1] || "period";
			const g = [];
			GEO[lvl].forEach(([name, , a0, a1, col]) => {
				const lo = Math.max(Math.min(a0, a1), Math.min(t0, t1)), hi = Math.min(Math.max(a0, a1), Math.max(t0, t1));
				if (hi <= lo) return;
				g.push(el("path", {
					d: bandPath(U(depthAtTime(hi)), U(depthAtTime(lo)), pFirst, pLast),
					fill: hex(col),
					"fill-opacity": geoLayer.bandOpacity,
					stroke: "none",
					"data-name": name
				}));
			});
			bgGroup.push(el("g", { id: mkId("geo-bands") }, g));
		}
	}
	if (bgGroup.length) root.push(el("g", { id: mkId("background") }, bgGroup));
	const hlEls = [];
	L("highlight").filter((h) => h.style !== "branches" && geo.nodes.has(h.nodeId)).forEach((h) => {
		const info = geo.nodes.get(h.nodeId);
		const parentInfo = info.parentId != null ? geo.nodes.get(info.parentId) : null;
		const u1 = parentInfo ? U((info.depth + parentInfo.depth) / 2) : Math.max(0, U(info.depth) - 4);
		let u2 = U(maxDepthOf(info));
		if (h.extend === "labels" && tipLayer) u2 = Math.max(...cladeTips(info).map((t) => labelEndU(t)));
		if (h.extend === "tracks") u2 = trackEndU();
		const d = bandPath(u1, u2 + 1, info.span[0], info.span[1], h.style === "round" ? 4 : 0);
		if (h.style === "gradient") {
			const gid = mkId("grad-" + (h.label || "clade"));
			const [x1, y1] = P(u1, info.pos), [x2, y2] = P(u2, info.pos);
			hlEls.push(el("g", { id: mkId("highlight-" + (h.label || h.nodeId)) }, [el("defs", {}, [el("linearGradient", {
				id: gid,
				gradientUnits: "userSpaceOnUse",
				x1: r2(x1),
				y1: r2(y1),
				x2: r2(x2),
				y2: r2(y2)
			}, [el("stop", {
				offset: "0",
				"stop-color": hex(h.fill),
				"stop-opacity": h.opacity
			}), el("stop", {
				offset: "1",
				"stop-color": hex(h.fill),
				"stop-opacity": 0
			})])]), el("path", {
				d,
				fill: `url(#${gid})`,
				stroke: "none"
			})]));
		} else hlEls.push(el("path", {
			id: mkId("highlight-" + (h.label || h.nodeId)),
			d,
			fill: hex(h.fill),
			"fill-opacity": h.opacity,
			stroke: "none"
		}));
	});
	if (hlEls.length) root.push(el("g", { id: mkId("clade-highlights") }, hlEls));
	function maxDepthOf(info) {
		if (info.tip) return info.collapsed ? info.cladeMaxDepth : info.depth;
		let mx = info.depth;
		walk(info.node, (n) => {
			const i = geo.nodes.get(n.id);
			if (i) mx = Math.max(mx, i.collapsed ? i.cladeMaxDepth : i.depth);
		});
		return mx;
	}
	function cladeTips(info) {
		return geo.tips.filter((t) => t.span[0] >= info.span[0] - 1e-9 && t.span[1] <= info.span[1] + 1e-9);
	}
	function tipDepthU(t) {
		return U(t.collapsed ? t.cladeMaxDepth : t.depth);
	}
	function labelStartU(t) {
		return (tipLayer?.align ? U(maxDepth) : tipDepthU(t)) + labelOffset;
	}
	function labelEndU(t) {
		return labelStartU(t) + (tipW.get(t.node.id) || 0);
	}
	const labelsEndU = tipLayer ? Math.max(...geo.tips.map(labelEndU)) : U(maxDepth);
	let trackCursor = labelsEndU;
	function trackEndU() {
		return labelsEndU + tracksW;
	}
	L("hpd").forEach((l) => {
		const key = hpdKey;
		if (!key) return;
		const els = [];
		geo.nodes.forEach((info) => {
			const v = info.node.annotations?.[key];
			if (!Array.isArray(v) || v.length < 2 || info.tip) return;
			const d1 = maxDepth - Number(v[1]), d0 = maxDepth - Number(v[0]);
			const u1 = U(Math.min(d0, d1)), u2 = U(Math.max(d0, d1));
			const half = l.width / 2 / (cs.kind === "cart" ? cs.ky : 1);
			if (cs.kind === "cart") els.push(el("path", {
				d: bandPath(u1, u2, info.pos - half, info.pos + half),
				fill: hex(l.color),
				"fill-opacity": l.opacity,
				stroke: "none"
			}));
			else if (cs.kind === "polar") els.push(el("path", {
				d: "M" + pt(P(u1, info.pos)) + "L" + pt(P(u2, info.pos)),
				stroke: hex(l.color),
				"stroke-opacity": l.opacity,
				"stroke-width": l.width,
				fill: "none"
			}));
		});
		if (els.length) root.push(el("g", { id: mkId("node-age-bars") }, els));
	});
	const branchEls = [];
	const baseStroke = {
		fill: "none",
		stroke: hex(br.color),
		"stroke-width": br.width,
		"stroke-linecap": br.lineCap,
		"stroke-linejoin": "round"
	};
	function edgePath(info, parentInfo) {
		if (cs.kind === "free") return "M" + pt(freeXY(parentInfo.node.id)) + "L" + pt(freeXY(info.node.id));
		const up = U(parentInfo.depth), uc = U(info.depth);
		const pp = parentInfo.pos, pc = info.pos;
		switch (type) {
			case "slanted": return "M" + pt(P(up, pp)) + "L" + pt(P(uc, pc));
			case "roundrect": {
				if (Math.abs(pc - pp) < 1e-9) return "M" + pt(P(up, pp)) + "L" + pt(P(uc, pc));
				const rr = Math.min(lay.cornerRadius || 4, Math.abs(uc - up), Math.abs(pc - pp) * cs.ky);
				const pMid = pc - (pc > pp ? 1 : -1) * rr / cs.ky;
				return "M" + pt(P(up, pp)) + "L" + pt(P(up, pMid)) + "Q" + pt(P(up, pc)) + " " + pt(P(up + rr, pc)) + "L" + pt(P(uc, pc));
			}
			case "ellipse": {
				const a = P(up, pp), b = P(uc, pc), c1 = P(up, pc);
				return "M" + pt(a) + "Q" + pt(c1) + " " + pt(b);
			}
			default: return "M" + pt(P(up, pp)) + arcTo(up, pp, pc) + "L" + pt(P(uc, pc));
		}
	}
	function segmentedEdge(info, parentInfo, c0, c1, scaleFn, discrete) {
		const up = U(parentInfo.depth), uc = U(info.depth);
		const pp = parentInfo.pos, pc = info.pos;
		const out = [];
		const connector = cs.kind === "free" ? null : type === "slanted" || type === "ellipse" ? null : "M" + pt(P(up, pp)) + arcTo(up, pp, pc);
		const isLogScale = !discrete && branchASR?.scale?.log && c0 > 0 && c1 > 0;
		const colorAt = (t) => discrete ? t < .5 ? c0 : c1 : scaleFn(isLogScale ? c0 * Math.pow(c1 / c0, t) : c0 + (c1 - c0) * t);
		if (connector) out.push(el("path", {
			d: connector,
			...baseStroke,
			stroke: discrete ? c0 : scaleFn(c0)
		}));
		const a = cs.kind === "free" ? freeXY(parentInfo.node.id) : connector ? P(up, pc) : P(up, pp);
		const b = cs.kind === "free" ? freeXY(info.node.id) : P(uc, pc);
		const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
		const nseg = discrete ? 2 : Math.max(1, Math.min(40, Math.ceil(len / 2.5)));
		for (let k = 0; k < nseg; k++) {
			const t0 = k / nseg, t1 = (k + 1) / nseg;
			const x0 = a[0] + (b[0] - a[0]) * t0, y0 = a[1] + (b[1] - a[1]) * t0;
			const x1 = a[0] + (b[0] - a[0]) * t1, y1 = a[1] + (b[1] - a[1]) * t1;
			out.push(el("path", {
				d: `M${r2(x0)},${r2(y0)}L${r2(x1)},${r2(y1)}`,
				...baseStroke,
				"stroke-linecap": k < nseg - 1 ? "butt" : br.lineCap,
				stroke: colorAt((t0 + t1) / 2)
			}));
		}
		return out;
	}
	geo.nodes.forEach((info) => {
		const n = info.node;
		nodeMeta.set(n.id, {
			xy: nodeXY(n.id),
			tip: info.tip,
			collapsed: info.collapsed,
			name: n.name
		});
		if (info.parentId == null) return;
		const parentInfo = geo.nodes.get(info.parentId);
		const dash = isLow(n) ? { "stroke-dasharray": lowSup.dash } : {};
		const grad = edgeGradient.get(n.id);
		if (grad && branchASR) {
			if (grad[0] === "D") branchEls.push(el("g", {}, segmentedEdge(info, parentInfo, grad[1], grad[2], null, true)));
			else if (isFinite(grad[0]) && isFinite(grad[1])) branchEls.push(el("g", {}, segmentedEdge(info, parentInfo, grad[0], grad[1], branchASR.scale.fn, false)));
			else branchEls.push(el("path", {
				d: edgePath(info, parentInfo),
				...baseStroke,
				stroke: hex("#BBBBBB"),
				...dash
			}));
			return;
		}
		const col = edgeColor.get(n.id);
		branchEls.push(el("path", {
			d: edgePath(info, parentInfo),
			...baseStroke,
			...col ? { stroke: col } : {},
			...dash
		}));
	});
	if (drawRootEdge && cs.kind !== "free") {
		const r = geo.nodes.get(geo.rootId);
		branchEls.unshift(el("path", {
			d: "M" + pt(P(U(r.depth - drawRootEdge), r.pos)) + "L" + pt(P(U(r.depth), r.pos)),
			...baseStroke
		}));
	}
	root.push(el("g", { id: mkId("tree-branches") }, branchEls));
	const colEls = [];
	geo.tips.filter((t) => t.collapsed).forEach((t) => {
		const pad = .15 * (t.span[1] - t.span[0]);
		const a = P(U(t.depth), t.pos), b = P(U(t.cladeMaxDepth), t.span[0] + pad), c = P(U(t.cladeMaxDepth), t.span[1] - pad);
		const col = S.collapsed[t.node.id]?.fill || "#BDBDBD";
		colEls.push(el("path", {
			id: mkId("collapsed-" + (tipText.get(t.node.id) || t.node.id)),
			d: `M${pt(a)}L${pt(b)}L${pt(c)}Z`,
			fill: hex(col),
			stroke: hex(edgeColor.get(t.node.id) || br.color),
			"stroke-width": br.width,
			"stroke-linejoin": "round"
		}));
	});
	if (colEls.length) root.push(el("g", { id: mkId("collapsed-clades") }, colEls));
	L("taxaLinks").forEach((l) => {
		const els = [];
		(l.links || []).forEach((lk) => {
			const a = geo.tips.find((t) => t.node.name === lk.from), b = geo.tips.find((t) => t.node.name === lk.to);
			if (!a || !b) return;
			const ua = tipDepthU(a), ub = tipDepthU(b);
			let d;
			if (cs.kind === "polar") {
				const pa = P(ua, a.pos), pb = P(ub, b.pos), c = [cs.cx, cs.cy];
				const k = 1 - (l.curvature ?? .5);
				const ctrl = [c[0] + (pa[0] + pb[0] - 2 * c[0]) / 2 * k, c[1] + (pa[1] + pb[1] - 2 * c[1]) / 2 * k];
				d = `M${pt(pa)}Q${pt(ctrl)} ${pt(pb)}`;
			} else if (cs.kind === "cart") {
				const umax = Math.max(ua, ub) + Math.abs(a.pos - b.pos) * cs.ky * (l.curvature ?? .5);
				d = `M${pt(P(ua, a.pos))}C${pt(P(umax, a.pos))} ${pt(P(umax, b.pos))} ${pt(P(ub, b.pos))}`;
			} else return;
			els.push(el("path", {
				d,
				fill: "none",
				stroke: hex(lk.color || l.color),
				"stroke-width": l.width,
				"stroke-opacity": l.opacity,
				...l.dashed ? { "stroke-dasharray": "2 1.5" } : {}
			}));
		});
		if (els.length) root.push(el("g", { id: mkId("taxa-links") }, els));
	});
	const shapeEl = (shape, x, y, size, attrs) => {
		const r = size / 2;
		switch (shape) {
			case "square": return el("rect", {
				x: r2(x - r),
				y: r2(y - r),
				width: r2(size),
				height: r2(size),
				...attrs
			});
			case "triangle": return el("path", {
				d: `M${r2(x)},${r2(y - r * 1.15)}L${r2(x + r)},${r2(y + r * .85)}L${r2(x - r)},${r2(y + r * .85)}Z`,
				...attrs
			});
			case "diamond": return el("path", {
				d: `M${r2(x)},${r2(y - r * 1.2)}L${r2(x + r)},${r2(y)}L${r2(x)},${r2(y + r * 1.2)}L${r2(x - r)},${r2(y)}Z`,
				...attrs
			});
			default: return el("circle", {
				cx: r2(x),
				cy: r2(y),
				r: r2(r),
				...attrs
			});
		}
	};
	L("nodePoints").forEach((l) => {
		l.colorBy;
		const els = [];
		geo.nodes.forEach((info) => {
			if (info.tip) return;
			if (!l.includeRoot && info.parentId == null) return;
			const [x, y] = nodeXY(info.node.id);
			els.push(shapeEl(l.shape, x, y, l.size, {
				fill: hex(l.fill),
				stroke: l.stroke === "none" ? "none" : hex(l.stroke),
				"stroke-width": l.strokeWidth
			}));
		});
		root.push(el("g", { id: mkId("node-points") }, els));
	});
	L("supportSymbols").forEach((l) => {
		const els = [];
		let mx = 0;
		walk(tree, (n) => {
			const s = supportOf(n, l.key);
			if (s != null) mx = Math.max(mx, s);
		});
		const pct = l.percentScale === "auto" ? mx > 1.0001 : l.percentScale === true;
		const th = [...l.thresholds].sort((a, b) => b.min - a.min);
		geo.nodes.forEach((info) => {
			if (info.tip || info.parentId == null) return;
			const s = supportOf(info.node, l.key);
			if (s == null) return;
			const v = pct ? s / 100 : s;
			const t = th.find((x) => v >= x.min);
			if (!t) return;
			const [x, y] = nodeXY(info.node.id);
			els.push(shapeEl(l.shape, x, y, l.size, {
				fill: hex(t.fill),
				stroke: l.stroke === "none" ? "none" : hex(l.stroke),
				"stroke-width": l.strokeWidth
			}));
		});
		root.push(el("g", { id: mkId("support-symbols") }, els));
	});
	L("nodeLabels").forEach((l) => {
		const size = l.fontSize || baseSize * .85;
		const els = [];
		geo.nodes.forEach((info) => {
			if (info.tip) return;
			const n = info.node;
			let v = null;
			if (l.source === "support") v = supportOf(n, "auto");
			else if (l.source === "name") v = n.name || null;
			else if (l.source === "age") v = timeOf ? timeOf(info.depth) : maxDepth - info.depth;
			else if (l.source === "annotation") v = n.annotations?.[l.annotationKey] ?? null;
			if (v == null || v === "" || Array.isArray(v)) return;
			if (typeof v === "number") {
				if (l.min != null && v < l.min) return;
				if (l.max != null && v > l.max) return;
				v = l.percent ? Math.round(v * 100) : l.decimals != null ? v.toFixed(l.decimals) : fmt(v);
			}
			const [x, y] = nodeXY(n.id);
			const style = tf(size, {
				color: l.color,
				anchor: "end"
			});
			if (cs.kind === "cart" && (cs.dir === "right" || cs.dir === "left")) {
				const sx = cs.dir === "right" ? -1.2 : 1.2;
				els.push(el("text", {
					x: r2(x + sx),
					y: r2(l.position === "below" ? y + size * 1.05 : l.position === "center" ? y + size * .35 : y - 1.4),
					...style,
					"text-anchor": cs.dir === "right" ? "end" : "start"
				}, null, String(v)));
			} else els.push(el("text", {
				x: r2(x + 1.5),
				y: r2(y - 1.5),
				...style,
				"text-anchor": "start"
			}, null, String(v)));
		});
		root.push(el("g", { id: mkId("node-labels") }, els));
	});
	L("pies").forEach((l) => {
		if (!l.column) return;
		const res = asrFor(l.column);
		const sc = scaleFor(l.column);
		if (!res || res.type !== "discrete" || !sc) return;
		const els = [];
		geo.nodes.forEach((info) => {
			if (info.tip && !l.tips) return;
			if (info.collapsed) return;
			const probs = res.probs.get(info.node.id);
			if (!probs) return;
			const [x, y] = nodeXY(info.node.id);
			const slices = [];
			let a = -Math.PI / 2;
			const R = l.radius;
			const nz = [...probs].map((p, i) => [p, i]).filter(([p]) => p > 1e-6);
			if (nz.length === 1) slices.push(el("circle", {
				cx: r2(x),
				cy: r2(y),
				r: r2(R),
				fill: sc.fn(res.states[nz[0][1]]),
				stroke: hex(l.stroke),
				"stroke-width": l.strokeWidth
			}));
			else nz.forEach(([p, i]) => {
				const b = a + p * 2 * Math.PI;
				const large = p > .5 ? 1 : 0;
				const d = `M${r2(x)},${r2(y)}L${r2(x + R * Math.cos(a))},${r2(y + R * Math.sin(a))}A${r2(R)},${r2(R)} 0 ${large} 1 ${r2(x + R * Math.cos(b))},${r2(y + R * Math.sin(b))}Z`;
				slices.push(el("path", {
					d,
					fill: sc.fn(res.states[i]),
					stroke: hex(l.stroke),
					"stroke-width": l.strokeWidth,
					"stroke-linejoin": "round"
				}));
				a = b;
			});
			els.push(el("g", { id: mkId("pie-node-" + info.node.id) }, slices));
		});
		root.push(el("g", { id: mkId("ancestral-pies-" + l.column) }, els));
	});
	L("tipPoints").forEach((l) => {
		const sc = l.colorBy ? scaleFor(l.colorBy) : null;
		const els = [];
		geo.tips.forEach((t) => {
			if (t.collapsed) return;
			const u = tipDepthU(t) + (l.offset || 0);
			const [x, y] = cs.kind === "free" ? freeXY(t.node.id) : P(u, t.pos);
			const fill = sc ? sc.fn(join.map.get(t.node.name)?.[l.colorBy]) : hex(l.fill);
			els.push(shapeEl(l.shape, x, y, l.size, {
				fill,
				stroke: l.stroke === "none" ? "none" : hex(l.stroke),
				"stroke-width": l.strokeWidth
			}));
		});
		root.push(el("g", { id: mkId("tip-points") }, els));
	});
	if (tipLayer) {
		const sc = tipLayer.colorBy ? scaleFor(tipLayer.colorBy) : null;
		const els = [];
		const leaders = [];
		geo.tips.forEach((t) => {
			const str = tipText.get(t.node.id);
			if (!str) return;
			const color = sc ? sc.fn(join.map.get(t.node.name)?.[tipLayer.colorBy]) : tipLayer.color;
			const style = tf(tipFont, {
				italic: tipLayer.italic && !t.collapsed,
				bold: tipLayer.bold,
				color
			});
			if (cs.kind === "free") {
				const me = freeXY(t.node.id);
				const par = freeXY(cs.parentOf.get(t.node.id) ?? t.node.id);
				const ang = Math.atan2(me[1] - par[1], me[0] - par[0]);
				const x = me[0] + Math.cos(ang) * labelOffset, y = me[1] + Math.sin(ang) * labelOffset;
				let rot = ang / DEG, anchor = "start";
				if (Math.cos(ang) < 0) {
					rot += 180;
					anchor = "end";
				}
				els.push(el("text", {
					x: r2(x),
					y: r2(y + tipFont * .35),
					...style,
					"text-anchor": anchor,
					transform: `rotate(${r2(rot)} ${r2(x)} ${r2(y)})`
				}, null, str));
				return;
			}
			const u = labelStartU(t);
			els.push(textOut(u, t.pos, str, style));
			if (tipLayer.align && tipLayer.leader !== "none" && U(maxDepth) - tipDepthU(t) > 3) {
				const u0 = tipDepthU(t) + 1.5, u1 = U(maxDepth) + labelOffset - 1.5;
				leaders.push(el("path", {
					d: "M" + pt(P(u0, t.pos)) + "L" + pt(P(u1, t.pos)),
					fill: "none",
					stroke: "#808080",
					"stroke-width": .35,
					...tipLayer.leader === "dotted" ? {
						"stroke-dasharray": "0.4 1.2",
						"stroke-linecap": "round"
					} : {}
				}));
			}
		});
		if (leaders.length) root.push(el("g", { id: mkId("tip-label-leaders") }, leaders));
		root.push(el("g", { id: mkId("tip-labels") }, els));
	}
	const tipsInOrder = geo.tips;
	trackSpecs.forEach((t) => {
		const l = t.layer;
		const u0 = trackCursor + t.offset;
		trackCursor = u0 + t.width;
		const els = [];
		if (l.type === "heatmap") {
			t.cols.forEach((col, ci) => {
				const sc = scaleFor(col);
				const ua = u0 + ci * (l.cellWidth + l.gap), ub = ua + l.cellWidth;
				const cells = [];
				tipsInOrder.forEach((tp) => {
					if (tp.collapsed) return;
					const v = join.map.get(tp.node.name)?.[col];
					cells.push(el("path", {
						d: bandPath(ua, ub, tp.span[0], tp.span[1]),
						fill: sc.fn(v),
						stroke: l.border === "none" ? "none" : hex(l.border),
						"stroke-width": .25
					}));
				});
				const children = [el("g", { id: mkId("cells-" + col) }, cells)];
				if (l.colnames) {
					const size = baseSize;
					if (cs.kind === "cart") {
						const [x, y] = P((ua + ub) / 2, nSlots);
						const ang = l.colnameAngle || 0;
						if (cs.dir === "right" || cs.dir === "left") if (ang === 0) children.push(el("text", {
							x: r2(x),
							y: r2(y + size + 2),
							...tf(size, { anchor: "middle" })
						}, null, col));
						else children.push(el("text", {
							x: r2(x + size * .35),
							y: r2(y + 3),
							...tf(size, { anchor: "end" }),
							transform: `rotate(${-ang} ${r2(x + size * .35)} ${r2(y + 3)})`
						}, null, col));
						else children.push(el("text", {
							x: r2(x + 3),
							y: r2(y + size * .35),
							...tf(size, { anchor: "start" })
						}, null, col));
					} else if (cs.kind === "polar" && type === "fan" && (lay.openAngle || 0) >= 4) {
						const th = angleOf(-.25);
						const [x, y] = P((ua + ub) / 2, -.25);
						let a = Math.atan2(Math.cos(th), Math.sin(th)) / DEG;
						let anchor = "start";
						if (Math.cos(a * DEG) < -1e-9) {
							a += 180;
							anchor = "end";
						}
						children.push(el("text", {
							...tf(size, { anchor }),
							...shift(x, y, size, a)
						}, null, col));
					}
				}
				els.push(el("g", { id: mkId("heatmap-" + col) }, children));
			});
			root.push(el("g", { id: mkId("heatmap") }, els));
			return;
		}
		const col = l.column;
		const vals = tipsInOrder.map((tp) => join.map.get(tp.node.name)?.[col]).filter((v) => v != null && !isNaN(v)).map(Number);
		if (!vals.length) return;
		const lo = Math.min(0, ...vals), hiRaw = Math.max(...vals);
		const dom = d3.scaleLinear().domain(l.type === "bars" ? [lo, hiRaw] : d3.extent(vals)).nice(3);
		const [dlo, dhi] = dom.domain();
		const toU = (v) => u0 + (v - dlo) / (dhi - dlo || 1) * l.width;
		const sc = l.colorBy ? scaleFor(l.colorBy) : null;
		const marks = [];
		tipsInOrder.forEach((tp) => {
			if (tp.collapsed) return;
			const v = join.map.get(tp.node.name)?.[col];
			if (v == null || isNaN(v)) return;
			const fill = sc ? sc.fn(join.map.get(tp.node.name)?.[l.colorBy]) : hex(l.fill);
			if (l.type === "bars") {
				const h = (tp.span[1] - tp.span[0]) * (1 - (l.barHeight ?? .7)) / 2;
				const a = toU(Math.min(0, v) < dlo ? dlo : Math.min(0, Number(v))), b = toU(Math.max(0, Number(v)));
				marks.push(el("path", {
					d: bandPath(Math.min(a, b), Math.max(a, b), tp.span[0] + h, tp.span[1] - h),
					fill,
					stroke: "none"
				}));
			} else {
				const [x, y] = P(toU(Number(v)), tp.pos);
				if (l.stem) marks.push(el("path", {
					d: "M" + pt(P(u0, tp.pos)) + "L" + pt([x, y]),
					stroke: "#999999",
					"stroke-width": .4,
					fill: "none"
				}));
				marks.push(el("circle", {
					cx: r2(x),
					cy: r2(y),
					r: r2(l.size / 2),
					fill,
					stroke: "none"
				}));
			}
		});
		const children = [el("g", { id: mkId("marks-" + col) }, marks)];
		if (cs.kind === "cart" && (cs.dir === "right" || cs.dir === "left") && (l.axis || l.title)) {
			const ax = [];
			const yb = P(0, nSlots)[1] + 2;
			if (l.axis) {
				const xa = P(toU(dlo), 0)[0], xb = P(toU(dhi), 0)[0];
				ax.push(el("path", {
					d: `M${r2(xa)},${r2(yb)}H${r2(xb)}`,
					stroke: "#000000",
					"stroke-width": .4,
					fill: "none"
				}));
				dom.ticks(3).forEach((tv) => {
					const x = P(toU(tv), 0)[0];
					ax.push(el("path", {
						d: `M${r2(x)},${r2(yb)}V${r2(yb + 2)}`,
						stroke: "#000000",
						"stroke-width": .4,
						fill: "none"
					}));
					ax.push(el("text", {
						x: r2(x),
						y: r2(yb + 2.5 + baseSize * .85),
						...tf(baseSize * .85, { anchor: "middle" })
					}, null, fmt(tv)));
				});
			}
			if (l.title) {
				const x = (P(u0, 0)[0] + P(u0 + l.width, 0)[0]) / 2;
				ax.push(el("text", {
					x: r2(x),
					y: r2(yb + (l.axis ? 3 + baseSize * 2 : baseSize + 1)),
					...tf(baseSize, { anchor: "middle" })
				}, null, col));
			}
			children.push(el("g", { id: mkId("axis-" + col) }, ax));
		}
		if (cs.kind === "cart" && l.type === "bars") {
			const [x0a, y0a] = P(toU(Math.max(dlo, 0)), 0), [x0b, y0b] = P(toU(Math.max(dlo, 0)), nSlots);
			children.push(el("path", {
				d: `M${r2(x0a)},${r2(y0a)}L${r2(x0b)},${r2(y0b)}`,
				stroke: "#000000",
				"stroke-width": .3,
				fill: "none"
			}));
		}
		root.push(el("g", { id: mkId(l.type + "-" + col) }, children));
	});
	if (cladeLayers.length && cs.kind !== "free") {
		const els = [];
		const baseU = Math.max(labelsEndU, trackCursor);
		cladeLayers.forEach((c) => {
			const l = c.layer;
			const before = levelW.slice(0, c.level).reduce((s, w) => s + w, 0);
			let uBar;
			if (l.align || c.level > 0) uBar = baseU + before + l.offset;
			else {
				const tipsIn = geo.tips.filter((t) => t.span[0] >= c.span[0] - 1e-9 && t.span[1] <= c.span[1] + 1e-9);
				uBar = Math.max(...tipsIn.map((t) => tipLayer ? labelEndU(t) : tipDepthU(t))) + l.offset;
			}
			const pad = .15;
			const pa = c.span[0] + pad, pb = c.span[1] - pad;
			const children = [];
			children.push(el("path", {
				d: "M" + pt(P(uBar, pa)) + arcTo(uBar, pa, pb),
				fill: "none",
				stroke: hex(l.color),
				"stroke-width": l.barWidth,
				"stroke-linecap": "butt"
			}));
			const st = tf(c.size, {
				italic: l.italic,
				bold: l.bold,
				color: l.color
			});
			children.push(textAlong(uBar + l.barWidth / 2 + l.textOffset, (pa + pb) / 2, l.text, st, { rotate: l.rotate }));
			els.push(el("g", { id: mkId("clade-label-" + l.text) }, children));
		});
		root.push(el("g", { id: mkId("clade-labels") }, els));
	}
	let bottomY = cs.contentBottom + 2;
	if (axisLayer && timeOf && cs.kind === "cart") {
		const t0 = timeOf(axisStartDepth), t1 = timeOf(maxDepth);
		const ticks = d3.scaleLinear().domain([Math.min(t0, t1), Math.max(t0, t1)]).nice(axisLayer.ticks || 5).ticks(axisLayer.ticks || 5).filter((t) => t >= Math.min(t0, t1) - 1e-9 && t <= Math.max(t0, t1) + 1e-9);
		const ax = [];
		if (!vertical) {
			const geoTop = bottomY;
			if (geoLayer && axisLayer.mode !== "distance") bottomY += geoH;
			const y = bottomY;
			const xa = P(U(axisStartDepth), 0)[0], xb = P(U(maxDepth), 0)[0];
			ax.push(el("path", {
				d: `M${r2(Math.min(xa, xb))},${r2(y)}H${r2(Math.max(xa, xb))}`,
				stroke: "#000000",
				"stroke-width": .5,
				fill: "none"
			}));
			ticks.forEach((tv) => {
				const x = P(U(depthAtTime(tv)), 0)[0];
				ax.push(el("path", {
					d: `M${r2(x)},${r2(y)}V${r2(y + 2.5)}`,
					stroke: "#000000",
					"stroke-width": .5,
					fill: "none"
				}));
				ax.push(el("text", {
					x: r2(x),
					y: r2(y + 3.2 + baseSize * .9),
					...tf(baseSize, { anchor: "middle" })
				}, null, fmt(tv)));
			});
			if (axisLayer.label) ax.push(el("text", {
				x: r2((xa + xb) / 2),
				y: r2(y + 5 + baseSize * 2.1),
				...tf(baseSize, { anchor: "middle" })
			}, null, axisLayer.label));
			root.push(el("g", { id: mkId("time-axis") }, ax));
			if (geoLayer && axisLayer.mode !== "distance") root.push(geoBars(geoTop, t0, t1));
			bottomY = Math.max(y + axisH, cs.contentBottom + heatColnameH);
		} else {
			const x = cs.x0 - 2;
			const ya = P(U(axisStartDepth), 0)[1], yb = P(U(maxDepth), 0)[1];
			ax.push(el("path", {
				d: `M${r2(x)},${r2(Math.min(ya, yb))}V${r2(Math.max(ya, yb))}`,
				stroke: "#000000",
				"stroke-width": .5,
				fill: "none"
			}));
			ticks.forEach((tv) => {
				const y = P(U(depthAtTime(tv)), 0)[1];
				ax.push(el("path", {
					d: `M${r2(x)},${r2(y)}H${r2(x - 2.5)}`,
					stroke: "#000000",
					"stroke-width": .5,
					fill: "none"
				}));
				ax.push(el("text", {
					x: r2(x - 3.5),
					y: r2(y + baseSize * .35),
					...tf(baseSize, { anchor: "end" })
				}, null, fmt(tv)));
			});
			root.push(el("g", { id: mkId("time-axis") }, ax));
		}
	} else if (axisLayer && timeOf && cs.kind === "polar") {
		const ax = [];
		const t0 = timeOf(rootEdgeUnits), t1 = timeOf(maxDepth);
		const ticks = d3.scaleLinear().domain([Math.min(t0, t1), Math.max(t0, t1)]).nice(axisLayer.ticks || 5).ticks(axisLayer.ticks || 5);
		const pAxis = type === "fan" ? -.4 : -0;
		ax.push(el("path", {
			d: "M" + pt(P(U(rootEdgeUnits), pAxis)) + "L" + pt(P(U(maxDepth), pAxis)),
			stroke: "#000000",
			"stroke-width": .5,
			fill: "none"
		}));
		ticks.forEach((tv) => {
			const u = U(depthAtTime(tv));
			if (u < -1e-6 || u > U(maxDepth) + 1e-6) return;
			const [x, y] = P(u, pAxis);
			const th = angleOf(pAxis);
			const nx = Math.sin(th) * 2.5, ny = Math.cos(th) * 2.5;
			ax.push(el("path", {
				d: `M${r2(x)},${r2(y)}L${r2(x + nx)},${r2(y + ny)}`,
				stroke: "#000000",
				"stroke-width": .5,
				fill: "none"
			}));
			ax.push(el("text", {
				x: r2(x + nx * 2.4),
				y: r2(y + ny * 2.4 + baseSize * .35),
				...tf(baseSize * .85, { anchor: "middle" })
			}, null, fmt(tv)));
		});
		root.push(el("g", { id: mkId("time-axis") }, ax));
	}
	if (scaleBarLayer && !axisLayer && cs.kind !== "polar") {
		const unitsPerPt = cs.kind === "free" ? 1 / cs.s : 1 / cs.kx;
		const target = (maxDepth - rootEdgeUnits) / 5 || 1;
		const len = scaleBarLayer.length || d3.tickStep(0, target * 2, 2) || target;
		const wpt = len / unitsPerPt;
		const x0 = m, y = (cs.kind === "free" ? cs.contentBottom : Math.max(bottomY, cs.contentBottom + heatColnameH)) + 4;
		root.push(el("g", { id: mkId("scale-bar") }, [el("path", {
			d: `M${r2(x0)},${r2(y)}H${r2(x0 + wpt)}`,
			stroke: "#000000",
			"stroke-width": scaleBarLayer.width,
			fill: "none"
		}), el("text", {
			x: r2(x0 + wpt / 2),
			y: r2(y + baseSize + 2),
			...tf(baseSize, { anchor: "middle" })
		}, null, scaleBarLayer.label || fmt(len))]));
	}
	function geoBars(y0, t0, t1) {
		const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
		const rows = [];
		geoLayer.levels.forEach((lvl, li) => {
			const y = y0 + li * geoLayer.height;
			const boxes = [];
			(GEO[lvl] || []).forEach(([name, abbr, a0, a1, col]) => {
				const s = Math.max(Math.min(a0, a1), lo), e = Math.min(Math.max(a0, a1), hi);
				if (e <= s) return;
				const xa = P(U(depthAtTime(e)), 0)[0], xb = P(U(depthAtTime(s)), 0)[0];
				const x = Math.min(xa, xb), w = Math.abs(xb - xa);
				const kids = [el("rect", {
					x: r2(x),
					y: r2(y),
					width: r2(w),
					height: r2(geoLayer.height),
					fill: hex(col),
					stroke: "#000000",
					"stroke-width": .3
				})];
				const fs = Math.min(baseSize * .85, geoLayer.height * .75);
				let lab = null;
				if (geoLayer.labels !== "none") {
					if ((geoLayer.labels === "auto" || geoLayer.labels === "full") && textWidth(name, fs, font) + 2 < w) lab = name;
					else if (geoLayer.labels !== "full" && textWidth(abbr, fs, font) + 1 < w) lab = abbr;
				}
				if (lab) kids.push(el("text", {
					x: r2(x + w / 2),
					y: r2(y + geoLayer.height / 2 + fs * .35),
					...tf(fs, { anchor: "middle" })
				}, null, lab));
				boxes.push(el("g", { id: mkId(name) }, kids));
			});
			rows.push(el("g", { id: mkId("geo-" + lvl) }, boxes));
		});
		return el("g", { id: mkId("geological-timescale") }, rows);
	}
	if (showLegend) {
		const els = [];
		if (legendPos === "right") {
			let y = m;
			const x = W - m - legendColW;
			legendBlocks.forEach((b) => {
				els.push(b.draw(x, y));
				y += b.h + 8;
			});
		} else {
			let x = m;
			const y = H - m - legendRowH();
			legendBlocks.forEach((b) => {
				els.push(b.draw(x, y));
				x += b.w + 14;
			});
		}
		root.push(el("g", { id: mkId("legends") }, els));
	}
	function buildLegend(desc) {
		const fs = legendFont;
		const sw = fs * 1.15;
		const lineH = fs * 1.45;
		if (desc.custom === "support") {
			const l = desc.layer;
			const items = [...l.thresholds].sort((a, b) => b.min - a.min);
			const title = "Support";
			return {
				w: Math.max(textWidth(title, fs, font, false, true), ...items.map((t) => sw + 4 + textWidth(t.label || ">= " + t.min, fs, font))),
				h: fs * 1.4 + items.length * lineH,
				draw: (x, y) => el("g", { id: mkId("legend-support") }, [el("text", {
					x: r2(x),
					y: r2(y + fs),
					...tf(fs, { bold: true })
				}, null, title), ...items.map((t, i) => {
					const yy = y + fs * 1.4 + i * lineH;
					return el("g", {}, [shapeEl(l.shape, x + sw / 2, yy + sw / 2, Math.min(sw, l.size * 1.2), {
						fill: hex(t.fill),
						stroke: l.stroke === "none" ? "none" : hex(l.stroke),
						"stroke-width": l.strokeWidth
					}), el("text", {
						x: r2(x + sw + 4),
						y: r2(yy + sw / 2 + fs * .35),
						...tf(fs)
					}, null, t.label || ">= " + t.min)]);
				})])
			};
		}
		if (desc.custom === "highlight") {
			const l = desc.layer;
			return {
				w: sw + 4 + textWidth(l.label, fs, font),
				h: lineH,
				draw: (x, y) => el("g", { id: mkId("legend-" + l.label) }, [el("rect", {
					x: r2(x),
					y: r2(y),
					width: r2(sw),
					height: r2(sw),
					fill: hex(l.fill),
					"fill-opacity": l.style === "branches" ? 1 : l.opacity,
					stroke: "none"
				}), el("text", {
					x: r2(x + sw + 4),
					y: r2(y + sw / 2 + fs * .35),
					...tf(fs)
				}, null, l.label)])
			};
		}
		const sc = desc.scale;
		const title = sc.title;
		if (sc.type === "continuous") {
			const barH = fs * 6, barW = sw;
			const labels = sc.ticks.map((t) => fmt(t));
			return {
				w: Math.max(textWidth(title, fs, font, false, true), barW + 4 + Math.max(0, ...labels.map((s) => textWidth(s, fs, font)))),
				h: fs * 1.4 + barH + fs * .5,
				draw: (x, y) => {
					const gid = mkId("legend-gradient-" + title);
					const y0 = y + fs * 1.4;
					const inv = (t) => sc.log ? Math.pow(10, Math.log10(sc.max) - t * (Math.log10(sc.max) - Math.log10(sc.min))) : sc.max - t * (sc.max - sc.min);
					const stops = d3.range(0, 1.0001, .1).map((t) => el("stop", {
						offset: r2(t),
						"stop-color": sc.fn(inv(t))
					}));
					const kids = [
						el("text", {
							x: r2(x),
							y: r2(y + fs),
							...tf(fs, { bold: true })
						}, null, title),
						el("defs", {}, [el("linearGradient", {
							id: gid,
							x1: "0",
							y1: "0",
							x2: "0",
							y2: "1"
						}, stops)]),
						el("rect", {
							x: r2(x),
							y: r2(y0),
							width: r2(barW),
							height: r2(barH),
							fill: `url(#${gid})`,
							stroke: "none"
						})
					];
					sc.ticks.forEach((t) => {
						const yy = y0 + barH * (1 - sc.pos(t));
						kids.push(el("path", {
							d: `M${r2(x + barW)},${r2(yy)}h1.5`,
							stroke: "#000000",
							"stroke-width": .4,
							fill: "none"
						}));
						kids.push(el("text", {
							x: r2(x + barW + 4),
							y: r2(yy + fs * .35),
							...tf(fs)
						}, null, fmt(t)));
					});
					return el("g", { id: mkId("legend-" + title) }, kids);
				}
			};
		}
		const levels = sc.levels;
		return {
			w: Math.max(textWidth(title, fs, font, false, true), sw + 4 + Math.max(0, ...levels.map((s) => textWidth(s, fs, font)))),
			h: fs * 1.4 + levels.length * lineH,
			draw: (x, y) => el("g", { id: mkId("legend-" + title) }, [el("text", {
				x: r2(x),
				y: r2(y + fs),
				...tf(fs, { bold: true })
			}, null, title), ...levels.map((lv, i) => {
				const yy = y + fs * 1.4 + i * lineH;
				return el("g", {}, [desc.shape === "line" ? el("path", {
					d: `M${r2(x)},${r2(yy + sw / 2)}h${r2(sw)}`,
					stroke: sc.map[lv],
					"stroke-width": Math.max(1.5, br.width * 2),
					fill: "none"
				}) : shapeEl(desc.shape === "circle" ? "circle" : "square", x + sw / 2, yy + sw / 2, sw, {
					fill: sc.map[lv],
					stroke: "none"
				}), el("text", {
					x: r2(x + sw + 4),
					y: r2(yy + sw / 2 + fs * .35),
					...tf(fs)
				}, null, lv)]);
			})])
		};
	}
	return {
		scene: el("g", { id: "figure" }, [...S.page.background && S.page.background !== "none" ? [el("rect", {
			id: mkId("page-background"),
			x: 0,
			y: 0,
			width: r2(W),
			height: r2(H),
			fill: hex(S.page.background)
		})] : [], ...root]),
		width: W,
		height: H,
		nodeMeta,
		stats: {
			tips: geo.tips.length,
			matched: join.matched,
			total: join.total,
			unmatched: join.unmatched
		},
		asr: { branch: branchASR }
	};
}
function treeKey(tree) {
	let s = 0;
	let k = 0;
	walk(tree, (n) => {
		k++;
		s = (s * 31 + n.id * 7 + (n.children?.length || 0) + Math.round((n.length || 0) * 1e6)) % 2147483647;
	});
	return k + ":" + s;
}
//#endregion
//#region src/core/svg.js
var esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function attrs(a) {
	let out = "";
	for (const [k, v] of Object.entries(a)) {
		if (v === void 0 || v === null || v === false) continue;
		out += ` ${k}="${esc(v)}"`;
	}
	return out;
}
function node(n, indent, opts) {
	const pad = opts.pretty ? "  ".repeat(indent) : "";
	const nl = opts.pretty ? "\n" : "";
	const a = { ...n.a };
	if (!opts.interactive) {
		for (const k of Object.keys(a)) if (k.startsWith("data-")) delete a[k];
	}
	if (n.t === "text") return `${pad}<text${attrs(a)}>${esc(n.text ?? "")}</text>${nl}`;
	if (!n.c || !n.c.length) {
		if (n.t === "g") return "";
		return `${pad}<${n.t}${attrs(a)}/>${nl}`;
	}
	const kids = n.c.filter(Boolean).map((c) => node(c, indent + 1, opts)).join("");
	if (n.t === "g" && !kids) return "";
	return `${pad}<${n.t}${attrs(a)}>${nl}${kids}${pad}</${n.t}>${nl}`;
}
function sceneToSVG(fig, opts = {}) {
	const o = {
		pretty: true,
		interactive: false,
		...opts
	};
	const w = Math.round(fig.width * 100) / 100, h = Math.round(fig.height * 100) / 100;
	const head = `<?xml version="1.0" encoding="UTF-8"?>\n`;
	const open = `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${o.displayWidth != null ? `${Math.round(o.displayWidth)}` : `${w}pt`}" height="${o.displayHeight != null ? `${Math.round(o.displayHeight)}` : `${h}pt`}" viewBox="0 0 ${w} ${h}">\n`;
	const meta = `  <title>${esc(o.title || "phyloScope figure")}</title>\n  <desc>Made with phyloScope 2.0. 1 unit = 1 pt. Text is live text in a PDF standard font.</desc>\n`;
	return (o.standalone === false ? "" : head) + open + meta + node(fig.scene, 1, o) + "</svg>\n";
}
//#endregion
//#region src/core/pdf.js
var num = (v, d = 0) => v == null || v === "" || isNaN(Number(v)) ? d : Number(v);
function pdfFont(cssFamily) {
	const f = String(cssFamily || "").toLowerCase();
	if (f.includes("courier") || f.includes("mono")) return "courier";
	if (f.includes("times") || f.includes("serif") && !f.includes("sans")) return "times";
	return "helvetica";
}
function tokenize(d) {
	const out = [];
	const re = /([MLHVQCAZmlhvqcaz])|(-?\d*\.?\d+(?:e[-+]?\d+)?)/g;
	let m;
	while (m = re.exec(d)) out.push(m[1] || Number(m[2]));
	return out;
}
function arcToBeziers(x1, y1, rx, ry, phi, fa, fs, x2, y2) {
	const rad = phi * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
	const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
	const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
	rx = Math.abs(rx);
	ry = Math.abs(ry);
	if (rx === 0 || ry === 0) return [[
		x1,
		y1,
		x2,
		y2,
		x2,
		y2
	]];
	const lam = x1p * x1p / (rx * rx) + y1p * y1p / (ry * ry);
	if (lam > 1) {
		rx *= Math.sqrt(lam);
		ry *= Math.sqrt(lam);
	}
	const sign = fa === fs ? -1 : 1;
	const num_ = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
	const co = sign * Math.sqrt(Math.max(0, num_ / (rx * rx * y1p * y1p + ry * ry * x1p * x1p)));
	const cxp = co * rx * y1p / ry, cyp = -co * ry * x1p / rx;
	const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
	const ang = (ux, uy, vx, vy) => {
		return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
	};
	const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
	let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
	if (!fs && dt > 0) dt -= 2 * Math.PI;
	else if (fs && dt < 0) dt += 2 * Math.PI;
	const segs = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2)));
	const delta = dt / segs;
	const out = [];
	const k = 4 / 3 * Math.tan(delta / 4);
	let t = t1;
	for (let i = 0; i < segs; i++) {
		const c1 = Math.cos(t), s1 = Math.sin(t), c2 = Math.cos(t + delta), s2 = Math.sin(t + delta);
		const p = (x, y) => [cos * rx * x - sin * ry * y + cx, sin * rx * x + cos * ry * y + cy];
		const [ax, ay] = p(c1 - k * s1, s1 + k * c1);
		const [bx, by] = p(c2 + k * s2, s2 - k * c2);
		const [ex, ey] = p(c2, s2);
		out.push([
			ax,
			ay,
			bx,
			by,
			ex,
			ey
		]);
		t += delta;
	}
	return out;
}
function tracePath(doc, d) {
	const tk = tokenize(d);
	let i = 0;
	let cmd = null;
	let x = 0, y = 0, sx = 0, sy = 0;
	let any = false;
	const nextNum = () => tk[i++];
	while (i < tk.length) {
		if (typeof tk[i] === "string") cmd = tk[i++];
		const rel = cmd === cmd.toLowerCase();
		const C = cmd.toUpperCase();
		if (C === "Z") {
			doc.close();
			x = sx;
			y = sy;
			continue;
		}
		if (C === "M") {
			let nx = nextNum(), ny = nextNum();
			if (rel) {
				nx += x;
				ny += y;
			}
			x = sx = nx;
			y = sy = ny;
			doc.moveTo(x, y);
			any = true;
			cmd = rel ? "l" : "L";
			continue;
		}
		if (C === "L") {
			let nx = nextNum(), ny = nextNum();
			if (rel) {
				nx += x;
				ny += y;
			}
			x = nx;
			y = ny;
			doc.lineTo(x, y);
			continue;
		}
		if (C === "H") {
			let nx = nextNum();
			if (rel) nx += x;
			x = nx;
			doc.lineTo(x, y);
			continue;
		}
		if (C === "V") {
			let ny = nextNum();
			if (rel) ny += y;
			y = ny;
			doc.lineTo(x, y);
			continue;
		}
		if (C === "Q") {
			let qx = nextNum(), qy = nextNum(), nx = nextNum(), ny = nextNum();
			if (rel) {
				qx += x;
				qy += y;
				nx += x;
				ny += y;
			}
			doc.curveTo(x + 2 / 3 * (qx - x), y + 2 / 3 * (qy - y), nx + 2 / 3 * (qx - nx), ny + 2 / 3 * (qy - ny), nx, ny);
			x = nx;
			y = ny;
			continue;
		}
		if (C === "C") {
			let a = nextNum(), b = nextNum(), c = nextNum(), e = nextNum(), nx = nextNum(), ny = nextNum();
			if (rel) {
				a += x;
				b += y;
				c += x;
				e += y;
				nx += x;
				ny += y;
			}
			doc.curveTo(a, b, c, e, nx, ny);
			x = nx;
			y = ny;
			continue;
		}
		if (C === "A") {
			const rx = nextNum(), ry = nextNum(), rot = nextNum(), fa = nextNum(), fs = nextNum();
			let nx = nextNum(), ny = nextNum();
			if (rel) {
				nx += x;
				ny += y;
			}
			arcToBeziers(x, y, rx, ry, rot, fa, fs, nx, ny).forEach((b) => doc.curveTo(...b));
			x = nx;
			y = ny;
			continue;
		}
		i++;
	}
	return any;
}
function parseRotate(tf) {
	const m = /rotate\(\s*(-?[\d.]+)(?:[\s,]+(-?[\d.]+)[\s,]+(-?[\d.]+))?\s*\)/.exec(tf || "");
	if (!m) return null;
	return {
		a: Number(m[1]),
		cx: num(m[2]),
		cy: num(m[3])
	};
}
function sceneToPDF(fig) {
	const W = fig.width, H = fig.height;
	const doc = new jsPDF({
		unit: "pt",
		format: [W, H],
		orientation: W > H ? "landscape" : "portrait",
		compress: true
	});
	doc.setProperties({
		title: "phyloScope figure",
		creator: "phyloScope 2.0"
	});
	const grads = /* @__PURE__ */ new Map();
	(function collect(n) {
		if (!n) return;
		if (n.t === "linearGradient") grads.set(n.a.id, n);
		(n.c || []).forEach(collect);
	})(fig.scene);
	const gstate = (fo, so) => doc.setGState(new doc.GState({
		opacity: fo,
		"stroke-opacity": so
	}));
	function paint(a, hasPath) {
		if (!hasPath) return;
		const fill = a.fill && a.fill !== "none" ? a.fill : null;
		const stroke = a.stroke && a.stroke !== "none" ? a.stroke : null;
		gstate(num(a["fill-opacity"], 1) * num(a.opacity, 1), num(a["stroke-opacity"], 1) * num(a.opacity, 1));
		if (fill) doc.setFillColor(fill);
		if (stroke) {
			doc.setDrawColor(stroke);
			doc.setLineWidth(num(a["stroke-width"], 1));
			doc.setLineCap(a["stroke-linecap"] || "butt");
			doc.setLineJoin(a["stroke-linejoin"] || "miter");
			const dash = a["stroke-dasharray"] ? String(a["stroke-dasharray"]).split(/[\s,]+/).map(Number) : [];
			doc.setLineDashPattern(dash, 0);
		}
		if (fill && stroke) doc.fillStroke();
		else if (fill) doc.fill();
		else if (stroke) doc.stroke();
		else doc.discardPath();
	}
	function gradientFill(n, g) {
		const a = n.a;
		const stops = g.c.map((s) => ({
			o: num(s.a.offset),
			c: s.a["stop-color"],
			op: num(s.a["stop-opacity"], 1)
		}));
		const lerp = (t) => {
			let k = 0;
			while (k < stops.length - 2 && t > stops[k + 1].o) k++;
			const s0 = stops[k], s1 = stops[k + 1] || s0;
			const u = s1.o === s0.o ? 0 : (t - s0.o) / (s1.o - s0.o);
			const c0 = hexToRgb(s0.c), c1 = hexToRgb(s1.c);
			return {
				c: c0.map((v, i) => Math.round(v + (c1[i] - v) * u)),
				op: s0.op + (s1.op - s0.op) * u
			};
		};
		if (n.t === "rect") {
			const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
			const vertical = num(g.a.y2) !== num(g.a.y1);
			const N = 48;
			for (let k = 0; k < N; k++) {
				const { c, op } = lerp((k + .5) / N);
				gstate(op, 1);
				doc.setFillColor(c[0], c[1], c[2]);
				if (vertical) doc.rect(x, y + h * k / N, w, h / N + .05, "F");
				else doc.rect(x + w * k / N, y, w / N + .05, h, "F");
			}
			return;
		}
		const { c, op } = lerp(.35);
		if (n.t === "path" && tracePath(doc, a.d)) {
			gstate(op, 1);
			doc.setFillColor(c[0], c[1], c[2]);
			doc.fill();
		}
	}
	function draw(n) {
		if (!n) return;
		const a = n.a || {};
		switch (n.t) {
			case "g":
			case "svg":
				(n.c || []).forEach(draw);
				return;
			case "defs":
			case "linearGradient":
			case "stop":
			case "title":
			case "desc": return;
			case "path": {
				const gm = /url\(#(.+)\)/.exec(a.fill || "");
				if (gm && grads.has(gm[1])) {
					gradientFill(n, grads.get(gm[1]));
					return;
				}
				paint(a, tracePath(doc, a.d));
				return;
			}
			case "rect": {
				const gm = /url\(#(.+)\)/.exec(a.fill || "");
				if (gm && grads.has(gm[1])) {
					gradientFill(n, grads.get(gm[1]));
					return;
				}
				const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
				doc.moveTo(x, y);
				doc.lineTo(x + w, y);
				doc.lineTo(x + w, y + h);
				doc.lineTo(x, y + h);
				doc.close();
				paint(a, true);
				return;
			}
			case "circle": {
				const cx = num(a.cx), cy = num(a.cy), r = num(a.r), k = .5522847498 * r;
				doc.moveTo(cx + r, cy);
				doc.curveTo(cx + r, cy + k, cx + k, cy + r, cx, cy + r);
				doc.curveTo(cx - k, cy + r, cx - r, cy + k, cx - r, cy);
				doc.curveTo(cx - r, cy - k, cx - k, cy - r, cx, cy - r);
				doc.curveTo(cx + k, cy - r, cx + r, cy - k, cx + r, cy);
				doc.close();
				paint(a, true);
				return;
			}
			case "line":
				doc.moveTo(num(a.x1), num(a.y1));
				doc.lineTo(num(a.x2), num(a.y2));
				paint({
					...a,
					fill: "none"
				}, true);
				return;
			case "text": {
				const size = num(a["font-size"], 7);
				const style = a["font-weight"] === "bold" ? a["font-style"] === "italic" ? "bolditalic" : "bold" : a["font-style"] === "italic" ? "italic" : "normal";
				doc.setFont(pdfFont(a["font-family"]), style);
				doc.setFontSize(size);
				gstate(num(a["fill-opacity"], 1), 1);
				doc.setTextColor(a.fill && a.fill !== "none" ? a.fill : "#000000");
				let x = num(a.x), y = num(a.y), deg = 0;
				const rot = parseRotate(a.transform);
				if (rot) {
					const t = rot.a * Math.PI / 180;
					const dx = x - rot.cx, dy = y - rot.cy;
					x = rot.cx + dx * Math.cos(t) - dy * Math.sin(t);
					y = rot.cy + dx * Math.sin(t) + dy * Math.cos(t);
					deg = rot.a;
				}
				const str = pdfText(n.text);
				const anchor = a["text-anchor"] || "start";
				if (anchor !== "start") {
					const w = doc.getTextWidth(str) * (anchor === "end" ? 1 : .5);
					const t = deg * Math.PI / 180;
					x -= w * Math.cos(t);
					y -= w * Math.sin(t);
				}
				doc.text(str, x, y, {
					angle: -deg,
					baseline: "alphabetic"
				});
				return;
			}
			default: (n.c || []).forEach(draw);
		}
	}
	draw(fig.scene);
	return doc;
}
function pdfText(t) {
	return String(t ?? "").replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/−/g, "-").replace(/×/g, "x").replace(/[^\u0020-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u2020\u2021\u2030\u20AC]/g, "?");
}
function hexToRgb(h) {
	const s = String(h).replace("#", "");
	const v = s.length === 3 ? s.split("").map((c) => c + c).join("") : s;
	return [
		parseInt(v.slice(0, 2), 16),
		parseInt(v.slice(2, 4), 16),
		parseInt(v.slice(4, 6), 16)
	];
}
//#endregion
//#region src/core/spec.js
var uid = 0;
var newId = (p = "L") => `${p}${Date.now().toString(36)}${(uid++).toString(36)}`;
var LAYER_TYPES = {
	tipLabels: {
		name: "Tip labels",
		defaults: {
			italic: true,
			bold: false,
			underscores: true,
			fontSize: null,
			color: "#000000",
			colorBy: null,
			offset: 2,
			align: false,
			leader: "dotted",
			labelColumn: null
		}
	},
	nodeLabels: {
		name: "Node labels",
		defaults: {
			source: "support",
			annotationKey: "",
			fontSize: null,
			color: "#333333",
			decimals: null,
			min: null,
			max: null,
			percent: false,
			position: "above"
		}
	},
	supportSymbols: {
		name: "Support symbols",
		defaults: {
			key: "auto",
			size: 3.2,
			shape: "circle",
			stroke: "#000000",
			strokeWidth: .4,
			thresholds: [{
				min: .95,
				fill: "#000000",
				label: "0.95–1"
			}, {
				min: .7,
				fill: "#9E9E9E",
				label: "0.70–0.95"
			}],
			percentScale: "auto",
			legend: true
		}
	},
	tipPoints: {
		name: "Tip points",
		defaults: {
			shape: "circle",
			size: 3,
			fill: "#000000",
			colorBy: null,
			stroke: "none",
			strokeWidth: .3,
			offset: 0
		}
	},
	nodePoints: {
		name: "Node points",
		defaults: {
			shape: "circle",
			size: 2.5,
			fill: "#000000",
			colorBy: null,
			stroke: "none",
			strokeWidth: .3,
			includeRoot: true
		}
	},
	highlight: {
		name: "Clade highlight",
		defaults: {
			nodeId: null,
			fill: "#56B4E9",
			opacity: .25,
			style: "rect",
			extend: "labels",
			label: "",
			legend: false
		}
	},
	cladeLabel: {
		name: "Clade label",
		defaults: {
			nodeId: null,
			tips: null,
			text: "Clade",
			color: "#000000",
			fontSize: null,
			italic: false,
			bold: false,
			barWidth: 1,
			offset: 6,
			textOffset: 3,
			align: true,
			rotate: false,
			level: "auto"
		}
	},
	heatmap: {
		name: "Heatmap",
		defaults: {
			columns: [],
			cellWidth: 8,
			gap: .6,
			offset: 4,
			colnames: true,
			colnameAngle: 90,
			border: "none",
			shared: false
		}
	},
	bars: {
		name: "Bar chart",
		defaults: {
			column: null,
			width: 50,
			offset: 4,
			fill: "#555555",
			colorBy: null,
			barHeight: .7,
			axis: true,
			title: true
		}
	},
	dots: {
		name: "Dot plot",
		defaults: {
			column: null,
			width: 50,
			offset: 4,
			size: 2.5,
			fill: "#000000",
			colorBy: null,
			axis: true,
			title: true,
			stem: false
		}
	},
	pies: {
		name: "Ancestral states (pies)",
		defaults: {
			column: null,
			radius: 4,
			tips: false,
			stroke: "#FFFFFF",
			strokeWidth: .3,
			minPie: 0
		}
	},
	hpd: {
		name: "Node age bars (HPD)",
		defaults: {
			key: "auto",
			color: "#4E79A7",
			width: 3.5,
			opacity: .55
		}
	},
	taxaLinks: {
		name: "Taxa links",
		defaults: {
			links: [],
			color: "#D55E00",
			width: .8,
			curvature: .5,
			opacity: .8,
			dashed: false
		}
	},
	timeAxis: {
		name: "Time axis",
		defaults: {
			mode: "time",
			rootAge: null,
			label: "Time (Ma)",
			ticks: 5,
			grid: "none",
			gridColor: "#DDDDDD"
		}
	},
	scaleBar: {
		name: "Scale bar",
		defaults: {
			length: null,
			label: "",
			width: .6
		}
	},
	geoScale: {
		name: "Geological timescale",
		defaults: {
			levels: ["epoch", "period"],
			height: 9,
			labels: "auto",
			bands: false,
			bandOpacity: .12
		}
	}
};
function makeLayer(type, props = {}) {
	const def = LAYER_TYPES[type];
	return {
		id: newId(),
		type,
		visible: true,
		...structuredClone(def.defaults),
		...props
	};
}
function defaultSpec() {
	return {
		version: 2,
		page: {
			widthMM: 180,
			heightMM: null,
			margin: 12,
			background: "none"
		},
		font: {
			family: "Helvetica",
			size: 7
		},
		layout: {
			type: "rectangular",
			direction: "right",
			branchLengths: "lengths",
			openAngle: 10,
			rotation: 0,
			innerRadius: 0,
			tipSpacing: null,
			rootEdge: 0,
			daylight: 3,
			collapseSlots: 2,
			cornerRadius: 4
		},
		branches: {
			color: "#000000",
			width: .6,
			lineCap: "butt",
			colorMode: "single",
			colorColumn: null,
			colorAnnotation: null,
			discreteStyle: "child",
			lowSupport: {
				enabled: false,
				key: "auto",
				threshold: .7,
				dash: "1.5 1.2"
			}
		},
		collapsed: {},
		scaled: {},
		scales: {},
		legend: {
			show: true,
			position: "right",
			fontSize: null
		},
		layers: [makeLayer("tipLabels")]
	};
}
//#endregion
//#region src/core/presets.js
var EXAMPLES = [
	{
		id: "timetree",
		name: "Time tree + heatmap + bars",
		tree: "simulated_48taxa.tre",
		data: "simulated_48taxa_traits.csv"
	},
	{
		id: "fan",
		name: "Fan with data rings",
		tree: "simulated_48taxa.tre",
		data: "simulated_48taxa_traits.csv"
	},
	{
		id: "asr",
		name: "Ancestral states (pies)",
		tree: "simulated_48taxa.tre",
		data: "simulated_48taxa_traits.csv"
	},
	{
		id: "beast",
		name: "BEAST tree with HPD bars",
		tree: "simulated_beast_mcc.nex",
		data: null
	},
	{
		id: "unrooted",
		name: "Unrooted (daylight)",
		tree: "simulated_48taxa.tre",
		data: "simulated_48taxa_traits.csv"
	},
	{
		id: "dendro",
		name: "Dendrogram (top-down)",
		tree: "simulated_48taxa.tre",
		data: "simulated_48taxa_traits.csv"
	},
	{
		id: "collapse",
		name: "Collapsed clade + dot plot",
		tree: "simulated_48taxa.tre",
		data: "simulated_48taxa_traits.csv"
	}
];
function presetSpec(id, tree) {
	const T = tipNames(tree);
	const genus = (g) => mrcaByNames(tree, T.filter((x) => x.startsWith(g + "_")));
	const s = defaultSpec();
	switch (id) {
		case "timetree":
			s.layers = [
				makeLayer("highlight", {
					nodeId: genus("Antea"),
					fill: "#56B4E9",
					label: "Antea"
				}),
				makeLayer("supportSymbols"),
				makeLayer("tipLabels"),
				makeLayer("heatmap", {
					columns: ["habitat", "reproduction"],
					cellWidth: 9
				}),
				makeLayer("bars", {
					column: "body_mass_g",
					width: 60,
					fill: "#555555"
				}),
				makeLayer("cladeLabel", {
					nodeId: genus("Hesper"),
					text: "Hesper"
				}),
				makeLayer("cladeLabel", {
					nodeId: genus("Antea"),
					text: "Antea"
				}),
				makeLayer("cladeLabel", {
					nodeId: genus("Cyrrha"),
					text: "Cyrrha"
				}),
				makeLayer("cladeLabel", {
					nodeId: genus("Borvus"),
					text: "Borvus"
				}),
				makeLayer("timeAxis", {
					label: "Time (Ma)",
					grid: "bands"
				}),
				makeLayer("geoScale", { levels: ["epoch", "period"] })
			];
			break;
		case "fan":
			s.layout.type = "fan";
			s.layout.openAngle = 20;
			s.branches.colorMode = "asr";
			s.branches.colorColumn = "body_mass_g";
			s.branches.width = 1;
			s.scales.body_mass_g = {
				log: true,
				palette: "plasma"
			};
			s.layers = [
				makeLayer("tipLabels", { fontSize: 5.5 }),
				makeLayer("heatmap", {
					columns: [
						"habitat",
						"reproduction",
						"mean_temp_C"
					],
					cellWidth: 7,
					gap: .8
				}),
				makeLayer("cladeLabel", {
					nodeId: genus("Antea"),
					text: "Antea",
					rotate: true
				}),
				makeLayer("timeAxis", {
					label: "",
					grid: "dashed"
				})
			];
			break;
		case "asr":
			s.page.widthMM = 120;
			s.branches.colorMode = "asr";
			s.branches.colorColumn = "habitat";
			s.branches.width = .9;
			s.layers = [
				makeLayer("pies", {
					column: "habitat",
					radius: 3.2
				}),
				makeLayer("tipPoints", {
					colorBy: "habitat",
					size: 3.4
				}),
				makeLayer("tipLabels", { offset: 4 }),
				makeLayer("scaleBar", {
					label: "10 Myr",
					length: 10
				})
			];
			break;
		case "beast":
			s.page.widthMM = 140;
			s.branches.lowSupport.enabled = true;
			s.branches.lowSupport.threshold = .9;
			s.layers = [
				makeLayer("hpd"),
				makeLayer("nodeLabels", {
					source: "annotation",
					annotationKey: "posterior",
					decimals: 2
				}),
				makeLayer("tipLabels"),
				makeLayer("timeAxis", { grid: "lines" }),
				makeLayer("geoScale", { levels: ["epoch"] })
			];
			break;
		case "unrooted":
			s.page.widthMM = 120;
			s.layout.type = "daylight";
			s.layers = [
				makeLayer("tipLabels", { fontSize: 5 }),
				makeLayer("tipPoints", {
					colorBy: "habitat",
					size: 2.5
				}),
				makeLayer("scaleBar", {})
			];
			break;
		case "dendro":
			s.layout.type = "roundrect";
			s.layout.direction = "down";
			s.layout.branchLengths = "cladogram";
			s.layers = [
				makeLayer("tipLabels", { fontSize: 5.5 }),
				makeLayer("heatmap", {
					columns: ["habitat"],
					cellWidth: 6
				}),
				makeLayer("cladeLabel", {
					nodeId: genus("Borvus"),
					text: "Borvus"
				})
			];
			break;
		case "collapse":
			s.page.widthMM = 120;
			s.layout.direction = "left";
			s.layout.type = "slanted";
			s.collapsed = { [genus("Antea")]: { label: "Antea (8 spp.)" } };
			s.layers = [
				makeLayer("tipLabels", { align: true }),
				makeLayer("dots", {
					column: "litter_size",
					width: 40,
					stem: true
				}),
				makeLayer("highlight", {
					nodeId: genus("Cyrrha"),
					style: "branches",
					fill: "#D55E00",
					label: "Cyrrha",
					legend: true
				})
			];
			break;
		default: break;
	}
	return s;
}
//#endregion
//#region src/ui/schemas.js
var SHAPES = [
	"circle",
	"square",
	"triangle",
	"diamond"
];
var LAYER_FIELDS = {
	tipLabels: [
		{
			key: "italic",
			label: "Italic",
			type: "bool"
		},
		{
			key: "bold",
			label: "Bold",
			type: "bool"
		},
		{
			key: "underscores",
			label: "Underscores as spaces",
			type: "bool"
		},
		{
			key: "fontSize",
			label: "Font size (pt)",
			type: "number",
			placeholder: "figure default",
			step: .5
		},
		{
			key: "color",
			label: "Colour",
			type: "color"
		},
		{
			key: "colorBy",
			label: "Colour by column",
			type: "column"
		},
		{
			key: "labelColumn",
			label: "Label text from column",
			type: "column"
		},
		{
			key: "offset",
			label: "Gap from tip (pt)",
			type: "number",
			step: .5
		},
		{
			key: "align",
			label: "Align labels",
			type: "bool"
		},
		{
			key: "leader",
			label: "Leader lines",
			type: "select",
			options: [
				"dotted",
				"solid",
				"none"
			],
			when: (l) => l.align
		}
	],
	nodeLabels: [
		{
			key: "source",
			label: "Show",
			type: "select",
			options: [
				["support", "Support values"],
				["annotation", "Annotation"],
				["age", "Node age"],
				["name", "Node name"]
			]
		},
		{
			key: "annotationKey",
			label: "Annotation",
			type: "annotationKey",
			when: (l) => l.source === "annotation"
		},
		{
			key: "decimals",
			label: "Decimals",
			type: "number",
			placeholder: "auto",
			step: 1
		},
		{
			key: "min",
			label: "Only show values ≥",
			type: "number",
			placeholder: "all"
		},
		{
			key: "percent",
			label: "Show as percent",
			type: "bool"
		},
		{
			key: "position",
			label: "Position",
			type: "select",
			options: [
				"above",
				"below",
				"center"
			]
		},
		{
			key: "fontSize",
			label: "Font size (pt)",
			type: "number",
			placeholder: "auto",
			step: .5
		},
		{
			key: "color",
			label: "Colour",
			type: "color"
		}
	],
	supportSymbols: [
		{
			key: "key",
			label: "Support from",
			type: "annotationKey",
			auto: true
		},
		{
			key: "thresholds",
			label: "Classes",
			type: "thresholds"
		},
		{
			key: "shape",
			label: "Shape",
			type: "select",
			options: SHAPES
		},
		{
			key: "size",
			label: "Size (pt)",
			type: "number",
			step: .2
		},
		{
			key: "stroke",
			label: "Outline",
			type: "colorOrNone"
		},
		{
			key: "strokeWidth",
			label: "Outline width",
			type: "number",
			step: .1
		},
		{
			key: "legend",
			label: "Show in legend",
			type: "bool"
		}
	],
	tipPoints: [
		{
			key: "shape",
			label: "Shape",
			type: "select",
			options: SHAPES
		},
		{
			key: "size",
			label: "Size (pt)",
			type: "number",
			step: .2
		},
		{
			key: "fill",
			label: "Fill",
			type: "color",
			when: (l) => !l.colorBy
		},
		{
			key: "colorBy",
			label: "Fill by column",
			type: "column"
		},
		{
			key: "stroke",
			label: "Outline",
			type: "colorOrNone"
		},
		{
			key: "offset",
			label: "Offset from tip (pt)",
			type: "number",
			step: .5
		}
	],
	nodePoints: [
		{
			key: "shape",
			label: "Shape",
			type: "select",
			options: SHAPES
		},
		{
			key: "size",
			label: "Size (pt)",
			type: "number",
			step: .2
		},
		{
			key: "fill",
			label: "Fill",
			type: "color"
		},
		{
			key: "stroke",
			label: "Outline",
			type: "colorOrNone"
		},
		{
			key: "includeRoot",
			label: "Include root",
			type: "bool"
		}
	],
	highlight: [
		{
			key: "nodeId",
			label: "Clade",
			type: "node"
		},
		{
			key: "style",
			label: "Style",
			type: "select",
			options: [
				["rect", "Box"],
				["round", "Rounded box"],
				["gradient", "Gradient box"],
				["branches", "Colour the branches"]
			]
		},
		{
			key: "fill",
			label: "Colour",
			type: "color"
		},
		{
			key: "opacity",
			label: "Opacity",
			type: "number",
			step: .05,
			min: 0,
			max: 1,
			when: (l) => l.style !== "branches"
		},
		{
			key: "extend",
			label: "Box extends to",
			type: "select",
			options: [
				["tree", "Tips"],
				["labels", "End of labels"],
				["tracks", "End of data tracks"]
			],
			when: (l) => l.style !== "branches"
		},
		{
			key: "label",
			label: "Legend label",
			type: "text"
		},
		{
			key: "legend",
			label: "Show in legend",
			type: "bool"
		}
	],
	cladeLabel: [
		{
			key: "nodeId",
			label: "Clade",
			type: "node"
		},
		{
			key: "text",
			label: "Text",
			type: "text"
		},
		{
			key: "italic",
			label: "Italic",
			type: "bool"
		},
		{
			key: "bold",
			label: "Bold",
			type: "bool"
		},
		{
			key: "fontSize",
			label: "Font size (pt)",
			type: "number",
			placeholder: "figure default",
			step: .5
		},
		{
			key: "color",
			label: "Colour",
			type: "color"
		},
		{
			key: "barWidth",
			label: "Bar width (pt)",
			type: "number",
			step: .25
		},
		{
			key: "offset",
			label: "Gap before bar (pt)",
			type: "number",
			step: .5
		},
		{
			key: "textOffset",
			label: "Gap before text (pt)",
			type: "number",
			step: .5
		},
		{
			key: "align",
			label: "Align with other clade labels",
			type: "bool"
		},
		{
			key: "rotate",
			label: "Rotate text along bar",
			type: "bool"
		},
		{
			key: "level",
			label: "Column",
			type: "select",
			options: [
				["auto", "Automatic"],
				["0", "1"],
				["1", "2"],
				["2", "3"],
				["3", "4"]
			]
		}
	],
	heatmap: [
		{
			key: "columns",
			label: "Columns",
			type: "columns"
		},
		{
			key: "cellWidth",
			label: "Cell width (pt)",
			type: "number",
			step: .5
		},
		{
			key: "gap",
			label: "Gap between columns (pt)",
			type: "number",
			step: .2
		},
		{
			key: "offset",
			label: "Gap before heatmap (pt)",
			type: "number",
			step: .5
		},
		{
			key: "colnames",
			label: "Column names",
			type: "bool"
		},
		{
			key: "colnameAngle",
			label: "Name angle",
			type: "select",
			options: [
				[0, "0°"],
				[45, "45°"],
				[90, "90°"]
			],
			when: (l) => l.colnames,
			numeric: true
		},
		{
			key: "border",
			label: "Cell borders",
			type: "colorOrNone"
		}
	],
	bars: [
		{
			key: "column",
			label: "Value column",
			type: "columnNum"
		},
		{
			key: "width",
			label: "Panel width (pt)",
			type: "number",
			step: 2
		},
		{
			key: "offset",
			label: "Gap before panel (pt)",
			type: "number",
			step: .5
		},
		{
			key: "fill",
			label: "Fill",
			type: "color",
			when: (l) => !l.colorBy
		},
		{
			key: "colorBy",
			label: "Fill by column",
			type: "column"
		},
		{
			key: "barHeight",
			label: "Bar thickness (0–1)",
			type: "number",
			step: .05,
			min: .05,
			max: 1
		},
		{
			key: "axis",
			label: "Axis",
			type: "bool"
		},
		{
			key: "title",
			label: "Title",
			type: "bool"
		}
	],
	dots: [
		{
			key: "column",
			label: "Value column",
			type: "columnNum"
		},
		{
			key: "width",
			label: "Panel width (pt)",
			type: "number",
			step: 2
		},
		{
			key: "offset",
			label: "Gap before panel (pt)",
			type: "number",
			step: .5
		},
		{
			key: "size",
			label: "Dot size (pt)",
			type: "number",
			step: .2
		},
		{
			key: "fill",
			label: "Fill",
			type: "color",
			when: (l) => !l.colorBy
		},
		{
			key: "colorBy",
			label: "Fill by column",
			type: "column"
		},
		{
			key: "stem",
			label: "Stems (lollipop)",
			type: "bool"
		},
		{
			key: "axis",
			label: "Axis",
			type: "bool"
		},
		{
			key: "title",
			label: "Title",
			type: "bool"
		}
	],
	pies: [
		{
			key: "column",
			label: "Discrete trait",
			type: "columnCat"
		},
		{
			key: "radius",
			label: "Radius (pt)",
			type: "number",
			step: .25
		},
		{
			key: "tips",
			label: "Pies at tips too",
			type: "bool"
		},
		{
			key: "stroke",
			label: "Slice outline",
			type: "colorOrNone"
		}
	],
	hpd: [
		{
			key: "key",
			label: "Interval annotation",
			type: "annotationKey",
			auto: true
		},
		{
			key: "color",
			label: "Colour",
			type: "color"
		},
		{
			key: "width",
			label: "Bar thickness (pt)",
			type: "number",
			step: .25
		},
		{
			key: "opacity",
			label: "Opacity",
			type: "number",
			step: .05,
			min: 0,
			max: 1
		}
	],
	taxaLinks: [
		{
			key: "links",
			label: "Links",
			type: "links"
		},
		{
			key: "color",
			label: "Colour",
			type: "color"
		},
		{
			key: "width",
			label: "Width (pt)",
			type: "number",
			step: .1
		},
		{
			key: "curvature",
			label: "Curvature",
			type: "number",
			step: .1
		},
		{
			key: "opacity",
			label: "Opacity",
			type: "number",
			step: .05,
			min: 0,
			max: 1
		},
		{
			key: "dashed",
			label: "Dashed",
			type: "bool"
		}
	],
	timeAxis: [
		{
			key: "mode",
			label: "Axis shows",
			type: "select",
			options: [["time", "Time before present"], ["distance", "Distance from root"]]
		},
		{
			key: "rootAge",
			label: "Root age",
			type: "number",
			placeholder: "tree height"
		},
		{
			key: "label",
			label: "Title",
			type: "text"
		},
		{
			key: "ticks",
			label: "Approx. ticks",
			type: "number",
			step: 1
		},
		{
			key: "grid",
			label: "Grid",
			type: "select",
			options: [
				["none", "None"],
				["lines", "Lines"],
				["dashed", "Dashed lines"],
				["bands", "Alternating bands"]
			]
		},
		{
			key: "gridColor",
			label: "Grid colour",
			type: "color",
			when: (l) => l.grid !== "none"
		}
	],
	scaleBar: [
		{
			key: "length",
			label: "Length (branch units)",
			type: "number",
			placeholder: "auto"
		},
		{
			key: "label",
			label: "Label",
			type: "text",
			placeholder: "auto"
		},
		{
			key: "width",
			label: "Line width (pt)",
			type: "number",
			step: .1
		}
	],
	geoScale: [
		{
			key: "levels",
			label: "Rows",
			type: "multi",
			options: [
				["epoch", "Epochs"],
				["period", "Periods"],
				["era", "Eras"]
			]
		},
		{
			key: "height",
			label: "Row height (pt)",
			type: "number",
			step: .5
		},
		{
			key: "labels",
			label: "Names",
			type: "select",
			options: [
				["auto", "Full or abbreviated"],
				["abbrev", "Abbreviated"],
				["full", "Full only"],
				["none", "None"]
			]
		},
		{
			key: "bands",
			label: "Shade the tree by interval",
			type: "bool"
		},
		{
			key: "bandOpacity",
			label: "Shade opacity",
			type: "number",
			step: .02,
			min: 0,
			max: 1,
			when: (l) => l.bands
		}
	]
};
var LAYER_GROUPS = [
	["Labels", [
		"tipLabels",
		"nodeLabels",
		"cladeLabel"
	]],
	["Symbols", [
		"tipPoints",
		"nodePoints",
		"supportSymbols",
		"pies"
	]],
	["Clades", ["highlight", "taxaLinks"]],
	["Data tracks", [
		"heatmap",
		"bars",
		"dots"
	]],
	["Time", [
		"timeAxis",
		"geoScale",
		"hpd",
		"scaleBar"
	]]
];
//#endregion
//#region src/ui/Fields.jsx
function Row({ label, children, hint }) {
	return /* @__PURE__ */ jsxs("label", {
		className: "ps-row",
		title: hint || "",
		children: [/* @__PURE__ */ jsx("span", {
			className: "ps-row-label",
			children: label
		}), /* @__PURE__ */ jsx("span", {
			className: "ps-row-ctl",
			children
		})]
	});
}
function Num({ value, onChange, step = 1, min, max, placeholder }) {
	const [draft, setDraft] = useState(null);
	return /* @__PURE__ */ jsx("input", {
		className: "ps-input ps-num",
		type: "number",
		step,
		min,
		max,
		placeholder,
		value: draft ?? (value == null ? "" : String(value)),
		onChange: (e) => {
			setDraft(e.target.value);
			if (e.target.value === "") onChange(null);
			else if (!isNaN(Number(e.target.value))) onChange(Number(e.target.value));
		},
		onBlur: () => setDraft(null)
	});
}
function Text({ value, onChange, placeholder }) {
	return /* @__PURE__ */ jsx("input", {
		className: "ps-input",
		type: "text",
		value: value ?? "",
		placeholder,
		onChange: (e) => onChange(e.target.value)
	});
}
function Bool({ value, onChange }) {
	return /* @__PURE__ */ jsx("input", {
		type: "checkbox",
		checked: !!value,
		onChange: (e) => onChange(e.target.checked)
	});
}
function Select({ value, onChange, options, numeric }) {
	const opts = options.map((o) => Array.isArray(o) ? o : [o, o]);
	return /* @__PURE__ */ jsx("select", {
		className: "ps-input",
		value: value ?? "",
		onChange: (e) => onChange(numeric ? Number(e.target.value) : e.target.value === "" ? null : e.target.value),
		children: opts.map(([v, l]) => /* @__PURE__ */ jsx("option", {
			value: v ?? "",
			children: l
		}, String(v)))
	});
}
function Color({ value, onChange, allowNone = false }) {
	const none = !value || value === "none";
	return /* @__PURE__ */ jsxs("span", {
		className: "ps-color",
		children: [
			/* @__PURE__ */ jsx("input", {
				type: "color",
				value: none ? "#000000" : value,
				disabled: none && allowNone,
				onChange: (e) => onChange(e.target.value.toUpperCase())
			}),
			/* @__PURE__ */ jsx("input", {
				className: "ps-input ps-hex",
				value: none ? "none" : value,
				onChange: (e) => {
					const v = e.target.value.trim();
					if (allowNone && (v === "" || v === "none")) onChange("none");
					else if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toUpperCase());
				}
			}),
			allowNone && /* @__PURE__ */ jsx("button", {
				type: "button",
				className: "ps-mini",
				onClick: () => onChange(none ? "#000000" : "none"),
				children: none ? "add" : "none"
			})
		]
	});
}
function Section({ title, children, right, open: open0 = true }) {
	const [open, setOpen] = useState(open0);
	return /* @__PURE__ */ jsxs("div", {
		className: "ps-section",
		children: [/* @__PURE__ */ jsxs("div", {
			className: "ps-section-head",
			onClick: () => setOpen(!open),
			children: [
				/* @__PURE__ */ jsx("span", {
					className: "ps-caret",
					children: open ? "▾" : "▸"
				}),
				/* @__PURE__ */ jsx("span", { children: title }),
				/* @__PURE__ */ jsx("span", {
					className: "ps-section-right",
					onClick: (e) => e.stopPropagation(),
					children: right
				})
			]
		}), open && /* @__PURE__ */ jsx("div", {
			className: "ps-section-body",
			children
		})]
	});
}
//#endregion
//#region src/ui/LayerInspector.jsx
function LayerInspector({ layer, onChange, ctx }) {
	const fields = LAYER_FIELDS[layer.type] || [];
	const set = (k, v) => onChange({
		...layer,
		[k]: v
	});
	return /* @__PURE__ */ jsx("div", {
		className: "ps-inspector",
		children: fields.filter((f) => !f.when || f.when(layer)).map((f) => /* @__PURE__ */ jsx(Field, {
			f,
			value: layer[f.key],
			set: (v) => set(f.key, v),
			ctx,
			layer
		}, f.key))
	});
}
function Field({ f, value, set, ctx, layer }) {
	const cols = ctx.columns || [];
	switch (f.type) {
		case "number": return /* @__PURE__ */ jsx(Row, {
			label: f.label,
			children: /* @__PURE__ */ jsx(Num, {
				value,
				onChange: set,
				step: f.step,
				min: f.min,
				max: f.max,
				placeholder: f.placeholder
			})
		});
		case "text": return /* @__PURE__ */ jsx(Row, {
			label: f.label,
			children: /* @__PURE__ */ jsx(Text, {
				value,
				onChange: set,
				placeholder: f.placeholder
			})
		});
		case "bool": return /* @__PURE__ */ jsx(Row, {
			label: f.label,
			children: /* @__PURE__ */ jsx(Bool, {
				value,
				onChange: set
			})
		});
		case "select": return /* @__PURE__ */ jsx(Row, {
			label: f.label,
			children: /* @__PURE__ */ jsx(Select, {
				value,
				onChange: set,
				options: f.options,
				numeric: f.numeric
			})
		});
		case "color": return /* @__PURE__ */ jsx(Row, {
			label: f.label,
			children: /* @__PURE__ */ jsx(Color, {
				value,
				onChange: set
			})
		});
		case "colorOrNone": return /* @__PURE__ */ jsx(Row, {
			label: f.label,
			children: /* @__PURE__ */ jsx(Color, {
				value,
				onChange: set,
				allowNone: true
			})
		});
		case "column": return /* @__PURE__ */ jsx(Row, {
			label: f.label,
			children: /* @__PURE__ */ jsx(Select, {
				value,
				onChange: set,
				options: [["", "—"], ...cols.map((c) => [c.name, c.name])]
			})
		});
		case "columnNum": return /* @__PURE__ */ jsx(Row, {
			label: f.label,
			children: /* @__PURE__ */ jsx(Select, {
				value,
				onChange: set,
				options: [["", "—"], ...cols.filter((c) => c.type === "continuous").map((c) => [c.name, c.name])]
			})
		});
		case "columnCat": return /* @__PURE__ */ jsx(Row, {
			label: f.label,
			children: /* @__PURE__ */ jsx(Select, {
				value,
				onChange: set,
				options: [["", "—"], ...cols.filter((c) => c.type === "discrete").map((c) => [c.name, c.name])]
			})
		});
		case "annotationKey": return /* @__PURE__ */ jsx(Row, {
			label: f.label,
			children: /* @__PURE__ */ jsx(Select, {
				value,
				onChange: set,
				options: [
					...f.auto ? [["auto", "Automatic"]] : [["", "—"]],
					...layer.type === "supportSymbols" ? [["label", "Internal node labels"]] : [],
					...ctx.annotationKeys.map((k) => [k, k])
				]
			})
		});
		case "columns":
			if (!cols.length) return /* @__PURE__ */ jsx("div", {
				className: "ps-note",
				children: "Load a data table to choose columns."
			});
			return /* @__PURE__ */ jsxs("div", {
				className: "ps-field-block",
				children: [/* @__PURE__ */ jsx("div", {
					className: "ps-row-label",
					children: f.label
				}), /* @__PURE__ */ jsx("div", {
					className: "ps-checklist",
					children: cols.map((c) => /* @__PURE__ */ jsxs("label", { children: [
						/* @__PURE__ */ jsx("input", {
							type: "checkbox",
							checked: (value || []).includes(c.name),
							onChange: (e) => {
								const cur = value || [];
								set(e.target.checked ? [...cur, c.name] : cur.filter((x) => x !== c.name));
							}
						}),
						" ",
						c.name,
						" ",
						/* @__PURE__ */ jsx("span", {
							className: "ps-dim",
							children: c.type === "continuous" ? "num" : "cat"
						})
					] }, c.name))
				})]
			});
		case "multi": return /* @__PURE__ */ jsxs("div", {
			className: "ps-field-block",
			children: [/* @__PURE__ */ jsx("div", {
				className: "ps-row-label",
				children: f.label
			}), /* @__PURE__ */ jsx("div", {
				className: "ps-checklist",
				children: f.options.map(([v, l]) => /* @__PURE__ */ jsxs("label", { children: [
					/* @__PURE__ */ jsx("input", {
						type: "checkbox",
						checked: (value || []).includes(v),
						onChange: (e) => {
							const cur = value || [];
							const next = e.target.checked ? [...cur, v] : cur.filter((x) => x !== v);
							set(f.options.map((o) => o[0]).filter((o) => next.includes(o)));
						}
					}),
					" ",
					l
				] }, v))
			})]
		});
		case "node": return /* @__PURE__ */ jsx(Row, {
			label: f.label,
			children: /* @__PURE__ */ jsxs("span", {
				className: "ps-node-pick",
				children: [/* @__PURE__ */ jsx("span", {
					className: "ps-dim",
					children: ctx.describeNode(value)
				}), /* @__PURE__ */ jsx("button", {
					type: "button",
					className: "ps-mini",
					disabled: ctx.selected == null,
					onClick: () => set(ctx.selected),
					children: "use selected"
				})]
			})
		});
		case "thresholds": return /* @__PURE__ */ jsxs("div", {
			className: "ps-field-block",
			children: [
				/* @__PURE__ */ jsxs("div", {
					className: "ps-row-label",
					children: [
						f.label,
						" ",
						/* @__PURE__ */ jsx("span", {
							className: "ps-dim",
							children: "(support ≥ min)"
						})
					]
				}),
				(value || []).map((t, i) => /* @__PURE__ */ jsxs("div", {
					className: "ps-thr",
					children: [
						/* @__PURE__ */ jsx(Num, {
							value: t.min,
							step: .05,
							onChange: (v) => set(value.map((x, j) => j === i ? {
								...x,
								min: v ?? 0
							} : x))
						}),
						/* @__PURE__ */ jsx(Color, {
							value: t.fill,
							onChange: (v) => set(value.map((x, j) => j === i ? {
								...x,
								fill: v
							} : x))
						}),
						/* @__PURE__ */ jsx(Text, {
							value: t.label,
							onChange: (v) => set(value.map((x, j) => j === i ? {
								...x,
								label: v
							} : x))
						}),
						/* @__PURE__ */ jsx("button", {
							type: "button",
							className: "ps-mini",
							onClick: () => set(value.filter((_, j) => j !== i)),
							children: "✕"
						})
					]
				}, i)),
				/* @__PURE__ */ jsx("button", {
					type: "button",
					className: "ps-mini",
					onClick: () => set([...value || [], {
						min: .5,
						fill: "#FFFFFF",
						label: "0.50–0.70"
					}]),
					children: "+ class"
				})
			]
		});
		case "links": return /* @__PURE__ */ jsxs("div", {
			className: "ps-field-block",
			children: [
				/* @__PURE__ */ jsx("div", {
					className: "ps-row-label",
					children: f.label
				}),
				(value || []).map((lk, i) => /* @__PURE__ */ jsxs("div", {
					className: "ps-thr",
					children: [
						/* @__PURE__ */ jsx(Select, {
							value: lk.from,
							options: ctx.tipNames,
							onChange: (v) => set(value.map((x, j) => j === i ? {
								...x,
								from: v
							} : x))
						}),
						/* @__PURE__ */ jsx("span", { children: "→" }),
						/* @__PURE__ */ jsx(Select, {
							value: lk.to,
							options: ctx.tipNames,
							onChange: (v) => set(value.map((x, j) => j === i ? {
								...x,
								to: v
							} : x))
						}),
						/* @__PURE__ */ jsx("button", {
							type: "button",
							className: "ps-mini",
							onClick: () => set(value.filter((_, j) => j !== i)),
							children: "✕"
						})
					]
				}, i)),
				/* @__PURE__ */ jsx("button", {
					type: "button",
					className: "ps-mini",
					onClick: () => set([...value || [], {
						from: ctx.tipNames[0],
						to: ctx.tipNames[ctx.tipNames.length - 1]
					}]),
					children: "+ link"
				})
			]
		});
		default: return null;
	}
}
//#endregion
//#region src/ui/Studio.jsx
var BASE = "/phylo-scope/";
var STORE_KEY = "phyloscope2-project";
function docReducer(state, action) {
	switch (action.type) {
		case "set": {
			const next = typeof action.fn === "function" ? action.fn(state.doc) : action.fn;
			if (next === state.doc) return state;
			return {
				doc: next,
				past: action.coalesce && state.lastKey === action.coalesce ? state.past : [...state.past, state.doc].slice(-80),
				future: [],
				lastKey: action.coalesce || null
			};
		}
		case "reset": return {
			doc: action.doc,
			past: [],
			future: [],
			lastKey: null
		};
		case "undo":
			if (!state.past.length) return state;
			return {
				doc: state.past[state.past.length - 1],
				past: state.past.slice(0, -1),
				future: [state.doc, ...state.future],
				lastKey: null
			};
		case "redo":
			if (!state.future.length) return state;
			return {
				doc: state.future[0],
				past: [...state.past, state.doc],
				future: state.future.slice(1),
				lastKey: null
			};
		default: return state;
	}
}
function loadStored() {
	try {
		const s = localStorage.getItem(STORE_KEY);
		return s ? JSON.parse(s) : null;
	} catch {
		return null;
	}
}
function download(name, data, type) {
	const blob = data instanceof Blob ? data : new Blob([data], { type });
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = name;
	document.body.appendChild(a);
	a.click();
	setTimeout(() => {
		URL.revokeObjectURL(url);
		a.remove();
	}, 500);
}
var commonGenus = (names) => {
	const g = names.map((n) => String(n).split(/[_\s]/)[0]);
	return g.length && g.every((x) => x === g[0]) ? g[0] : null;
};
function Studio() {
	const [st, dispatch] = useReducer(docReducer, null, () => ({
		doc: loadStored()?.doc || null,
		past: [],
		future: [],
		lastKey: null
	}));
	const doc = st.doc;
	const [selected, setSelected] = useState(null);
	const [hover, setHover] = useState(null);
	const [tab, setTab] = useState("layers");
	const [activeLayer, setActiveLayer] = useState(null);
	const [zoom, setZoom] = useState(null);
	const [msg, setMsg] = useState(null);
	const [showPaste, setShowPaste] = useState(false);
	const [menu, setMenu] = useState(null);
	const [trees, setTrees] = useState(null);
	const canvasRef = useRef(null);
	const [asrStore] = useState(() => ({ current: /* @__PURE__ */ new Map() }));
	const asrCache = asrStore;
	const [canvasSize, setCanvasSize] = useState({
		w: 900,
		h: 700
	});
	useEffect(() => {
		const el = canvasRef.current;
		if (!el) return;
		const ro = new ResizeObserver(([e]) => setCanvasSize({
			w: e.contentRect.width,
			h: e.contentRect.height
		}));
		ro.observe(el);
		return () => ro.disconnect();
	}, [doc == null]);
	const setDoc = useCallback((fn, coalesce) => dispatch({
		type: "set",
		fn,
		coalesce
	}), []);
	const setSpec = useCallback((fn, coalesce) => setDoc((d) => ({
		...d,
		spec: typeof fn === "function" ? fn(d.spec) : fn
	}), coalesce), [setDoc]);
	useEffect(() => {
		if (!doc) return;
		const t = setTimeout(() => {
			try {
				localStorage.setItem(STORE_KEY, JSON.stringify({ doc }));
			} catch {}
		}, 400);
		return () => clearTimeout(t);
	}, [doc]);
	useEffect(() => {
		const onKey = (e) => {
			if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
			const mod = e.metaKey || e.ctrlKey;
			if (mod && e.key.toLowerCase() === "z") {
				e.preventDefault();
				dispatch({ type: e.shiftKey ? "redo" : "undo" });
			} else if (mod && e.key.toLowerCase() === "y") {
				e.preventDefault();
				dispatch({ type: "redo" });
			} else if (e.key === "Escape") {
				setSelected(null);
				setMenu(null);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
	const flash = (text, kind = "info") => {
		setMsg({
			text,
			kind
		});
		setTimeout(() => setMsg((m) => m && m.text === text ? null : m), 5e3);
	};
	const fig = useMemo(() => {
		if (!doc?.tree) return null;
		try {
			return renderFigure({
				tree: doc.tree,
				table: doc.table,
				spec: doc.spec,
				asrCache: asrCache.current
			});
		} catch (e) {
			console.error(e);
			return { error: e.message };
		}
	}, [doc, asrCache]);
	const fitZoom = useMemo(() => {
		if (!fig || fig.error) return 1;
		return Math.max(.2, Math.min((canvasSize.w - 60) / fig.width, (canvasSize.h - 100) / fig.height, 3));
	}, [fig, canvasSize]);
	const z = zoom ?? fitZoom;
	const svgString = useMemo(() => fig && !fig.error ? sceneToSVG(fig, {
		pretty: false,
		displayWidth: fig.width * z,
		displayHeight: fig.height * z,
		standalone: false
	}) : "", [fig, z]);
	function loadTreeText(text, name) {
		let parsed;
		try {
			parsed = parseTreeText(text);
		} catch (e) {
			flash("Couldn't read that tree: " + e.message, "error");
			return;
		}
		if (!parsed.length) {
			flash("No tree found in that file.", "error");
			return;
		}
		if (parsed.length > 1) setTrees({
			list: parsed,
			name
		});
		applyTree(parsed[0].tree, name);
	}
	function applyTree(tree0, name) {
		const tree = assignIds(ladderize(assignIds(tree0)));
		setSelected(null);
		asrCache.current.clear();
		if (doc) setDoc((d) => ({
			...d,
			tree,
			name: name || d.name,
			spec: {
				...d.spec,
				collapsed: {},
				scaled: {},
				layers: d.spec.layers.map((l) => "nodeId" in l ? {
					...l,
					nodeId: null
				} : l)
			}
		}));
		else dispatch({
			type: "reset",
			doc: {
				tree,
				table: null,
				spec: defaultSpec(),
				name: name || "tree"
			}
		});
		flash(`Loaded ${countTips(tree)} tips.`);
	}
	function loadTableText(text, name) {
		let t;
		try {
			t = parseDelimited(text);
		} catch (e) {
			flash("Couldn't read that table: " + e.message, "error");
			return;
		}
		asrCache.current.clear();
		setDoc((d) => ({
			...d,
			table: {
				...t,
				name
			}
		}));
		setTab("data");
	}
	async function pickFile(accept, cb) {
		const inp = document.createElement("input");
		inp.type = "file";
		inp.accept = accept;
		inp.onchange = async () => {
			const f = inp.files[0];
			if (f) cb(await f.text(), f.name);
		};
		inp.click();
	}
	async function loadExample(ex) {
		setMenu(null);
		try {
			const tree = assignIds(ladderize(assignIds(parseTreeText(await (await fetch(BASE + "examples/" + ex.tree)).text())[0].tree)));
			const table = ex.data ? {
				...parseDelimited(await (await fetch(BASE + "examples/" + ex.data)).text()),
				name: ex.data
			} : null;
			asrCache.current.clear();
			setSelected(null);
			setActiveLayer(null);
			setZoom(null);
			dispatch({
				type: "set",
				fn: {
					tree,
					table,
					spec: presetSpec(ex.id, tree),
					name: ex.id
				}
			});
		} catch (e) {
			flash("Couldn't load the example: " + e.message, "error");
		}
	}
	function saveProject() {
		download((doc.name || "figure").replace(/\.[^.]+$/, "") + ".phyloscope.json", JSON.stringify({
			app: "phyloScope",
			version: 2,
			doc
		}, null, 1), "application/json");
	}
	function openProject() {
		pickFile(".json", (text) => {
			try {
				const j = JSON.parse(text);
				if (!j.doc?.tree || !j.doc?.spec) throw new Error("not a phyloScope project");
				asrCache.current.clear();
				setSelected(null);
				dispatch({
					type: "set",
					fn: {
						...j.doc,
						spec: {
							...defaultSpec(),
							...j.doc.spec
						}
					}
				});
			} catch (e) {
				flash("Couldn't open project: " + e.message, "error");
			}
		});
	}
	const base = (doc?.name || "figure").replace(/\.[^.]+$/, "");
	function exportSVG() {
		download(base + ".svg", sceneToSVG(fig, { title: base }), "image/svg+xml");
		setMenu(null);
	}
	function exportPDF() {
		sceneToPDF(fig).save(base + ".pdf");
		setMenu(null);
	}
	function exportPNG(dpi) {
		setMenu(null);
		const svg = sceneToSVG(fig, { title: base });
		const img = new Image();
		const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
		img.onload = () => {
			const s = dpi / 72;
			const c = document.createElement("canvas");
			c.width = Math.round(fig.width * s);
			c.height = Math.round(fig.height * s);
			const ctx = c.getContext("2d");
			ctx.fillStyle = "#ffffff";
			ctx.fillRect(0, 0, c.width, c.height);
			ctx.drawImage(img, 0, 0, c.width, c.height);
			c.toBlob((b) => download(`${base}-${dpi}dpi.png`, b), "image/png");
			URL.revokeObjectURL(url);
		};
		img.src = url;
	}
	function exportNewick() {
		download(base + ".nwk", toNewick(doc.tree), "text/plain");
		setMenu(null);
	}
	const selNode = doc?.tree && selected != null ? findById(doc.tree, selected) : null;
	const describeNode = (id) => {
		if (id == null || !doc?.tree) return "none";
		const n = findById(doc.tree, id);
		if (!n) return "missing";
		if (isTip(n)) return n.name;
		const t = descendantTips(n);
		return `${t.length} tips (${t[0].name.replace(/_/g, " ")} … ${t[t.length - 1].name.replace(/_/g, " ")})`;
	};
	function addLayer(type, props = {}) {
		const l = makeLayer(type, props);
		setSpec((s) => ({
			...s,
			layers: [...s.layers, l]
		}));
		setActiveLayer(l.id);
		setTab("layers");
		setMenu(null);
		return l;
	}
	const guessName = (n) => commonGenus(descendantTips(n).map((t) => t.name)) || "Clade";
	const treeEdit = (fn, keepSel = true) => {
		asrCache.current.clear();
		setDoc((d) => ({
			...d,
			tree: assignIds(fn(d.tree))
		}));
		if (!keepSel) setSelected(null);
	};
	const onWheel = (e) => {
		if (!(e.ctrlKey || e.metaKey)) return;
		e.preventDefault();
		setZoom((zz) => Math.max(.1, Math.min(8, (zz ?? fitZoom) * (e.deltaY < 0 ? 1.1 : 1 / 1.1))));
	};
	useEffect(() => {
		const el = canvasRef.current;
		if (!el) return;
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	});
	const ctx = useMemo(() => ({
		columns: doc?.table ? doc.table.columns.filter((c) => c.type !== "key") : [],
		annotationKeys: doc?.tree ? annotationKeys(doc.tree) : [],
		tipNames: doc?.tree ? tipNames(doc.tree) : [],
		selected,
		describeNode
	}), [doc, selected]);
	if (!doc) return /* @__PURE__ */ jsx(Welcome, {
		onExample: loadExample,
		onOpen: () => pickFile(".nwk,.tre,.tree,.nex,.nexus,.nxs,.txt", loadTreeText),
		onPaste: () => setShowPaste(true),
		showPaste,
		setShowPaste,
		loadTreeText,
		msg,
		onProject: openProject
	});
	const spec = doc.spec;
	return /* @__PURE__ */ jsxs("div", {
		className: "ps-app",
		onClick: () => setMenu(null),
		children: [
			/* @__PURE__ */ jsxs("header", {
				className: "ps-top",
				onClick: (e) => e.stopPropagation(),
				children: [
					/* @__PURE__ */ jsxs("div", {
						className: "ps-brand",
						children: [
							/* @__PURE__ */ jsx("img", {
								src: BASE + "favicon.svg",
								alt: ""
							}),
							/* @__PURE__ */ jsx("span", { children: "phyloScope" }),
							/* @__PURE__ */ jsx("em", { children: "2.0" })
						]
					}),
					/* @__PURE__ */ jsxs("div", {
						className: "ps-toolbar",
						children: [
							/* @__PURE__ */ jsxs(Menu, {
								label: "Tree",
								open: menu === "tree",
								onToggle: () => setMenu(menu === "tree" ? null : "tree"),
								children: [
									/* @__PURE__ */ jsx("button", {
										onClick: () => {
											setMenu(null);
											pickFile(".nwk,.tre,.tree,.nex,.nexus,.nxs,.txt", loadTreeText);
										},
										children: "Open tree file…"
									}),
									/* @__PURE__ */ jsx("button", {
										onClick: () => {
											setMenu(null);
											setShowPaste(true);
										},
										children: "Paste Newick / NEXUS…"
									}),
									/* @__PURE__ */ jsx("hr", {}),
									/* @__PURE__ */ jsx("button", {
										onClick: () => {
											setMenu(null);
											treeEdit((t) => ladderize(t, true));
										},
										children: "Ladderize (small clades up)"
									}),
									/* @__PURE__ */ jsx("button", {
										onClick: () => {
											setMenu(null);
											treeEdit((t) => ladderize(t, false));
										},
										children: "Ladderize (large clades up)"
									}),
									/* @__PURE__ */ jsx("button", {
										onClick: () => {
											setMenu(null);
											treeEdit((t) => midpointRoot(t), false);
										},
										children: "Midpoint root"
									}),
									/* @__PURE__ */ jsx("hr", {}),
									/* @__PURE__ */ jsx("button", {
										onClick: exportNewick,
										children: "Save tree as Newick"
									})
								]
							}),
							/* @__PURE__ */ jsx("button", {
								className: "ps-btn",
								onClick: () => pickFile(".csv,.tsv,.txt", loadTableText),
								children: "Load data"
							}),
							/* @__PURE__ */ jsx(Menu, {
								label: "Examples",
								open: menu === "ex",
								onToggle: () => setMenu(menu === "ex" ? null : "ex"),
								children: EXAMPLES.map((ex) => /* @__PURE__ */ jsx("button", {
									onClick: () => loadExample(ex),
									children: ex.name
								}, ex.id))
							}),
							/* @__PURE__ */ jsx("span", { className: "ps-sep" }),
							/* @__PURE__ */ jsx("button", {
								className: "ps-btn",
								disabled: !st.past.length,
								onClick: () => dispatch({ type: "undo" }),
								title: "Undo (Ctrl/⌘ Z)",
								children: "↶ Undo"
							}),
							/* @__PURE__ */ jsx("button", {
								className: "ps-btn",
								disabled: !st.future.length,
								onClick: () => dispatch({ type: "redo" }),
								title: "Redo (Ctrl/⌘ Shift Z)",
								children: "↷ Redo"
							}),
							/* @__PURE__ */ jsx("span", { className: "ps-sep" }),
							/* @__PURE__ */ jsxs(Menu, {
								label: "Project",
								open: menu === "proj",
								onToggle: () => setMenu(menu === "proj" ? null : "proj"),
								children: [
									/* @__PURE__ */ jsx("button", {
										onClick: () => {
											setMenu(null);
											saveProject();
										},
										children: "Save project file"
									}),
									/* @__PURE__ */ jsx("button", {
										onClick: () => {
											setMenu(null);
											openProject();
										},
										children: "Open project file…"
									}),
									/* @__PURE__ */ jsx("hr", {}),
									/* @__PURE__ */ jsx("button", {
										onClick: () => {
											setMenu(null);
											if (confirm("Start over? Unsaved changes to this figure will be lost.")) {
												localStorage.removeItem(STORE_KEY);
												dispatch({
													type: "reset",
													doc: null
												});
											}
										},
										children: "New figure"
									})
								]
							}),
							/* @__PURE__ */ jsxs(Menu, {
								label: "Export",
								primary: true,
								open: menu === "exp",
								onToggle: () => setMenu(menu === "exp" ? null : "exp"),
								disabled: !fig || fig.error,
								children: [
									/* @__PURE__ */ jsx("button", {
										onClick: exportSVG,
										children: "SVG (vector, for Illustrator / Inkscape)"
									}),
									/* @__PURE__ */ jsx("button", {
										onClick: exportPDF,
										children: "PDF (vector)"
									}),
									/* @__PURE__ */ jsx("hr", {}),
									/* @__PURE__ */ jsx("button", {
										onClick: () => exportPNG(300),
										children: "PNG 300 dpi"
									}),
									/* @__PURE__ */ jsx("button", {
										onClick: () => exportPNG(600),
										children: "PNG 600 dpi"
									})
								]
							})
						]
					}),
					/* @__PURE__ */ jsx("a", {
						className: "ps-classic",
						href: "?classic",
						children: "classic viewer"
					})
				]
			}),
			/* @__PURE__ */ jsxs("div", {
				className: "ps-main",
				children: [
					/* @__PURE__ */ jsxs("aside", {
						className: "ps-left",
						onClick: (e) => e.stopPropagation(),
						children: [/* @__PURE__ */ jsx("nav", {
							className: "ps-tabs",
							children: [
								["figure", "Figure"],
								["layers", "Layers"],
								["data", "Data"]
							].map(([k, l]) => /* @__PURE__ */ jsx("button", {
								className: tab === k ? "on" : "",
								onClick: () => setTab(k),
								children: l
							}, k))
						}), /* @__PURE__ */ jsxs("div", {
							className: "ps-panel",
							children: [
								tab === "figure" && /* @__PURE__ */ jsx(FigurePanel, {
									spec,
									setSpec,
									ctx
								}),
								tab === "layers" && /* @__PURE__ */ jsx(LayersPanel, {
									spec,
									setSpec,
									active: activeLayer,
									setActive: setActiveLayer,
									addLayer,
									ctx
								}),
								tab === "data" && /* @__PURE__ */ jsx(DataPanel, {
									doc,
									setDoc,
									fig,
									onLoad: () => pickFile(".csv,.tsv,.txt", loadTableText),
									clearAsr: () => asrCache.current.clear()
								})
							]
						})]
					}),
					/* @__PURE__ */ jsxs("section", {
						className: "ps-canvas",
						ref: canvasRef,
						onClick: () => setSelected(null),
						children: [
							fig?.error && /* @__PURE__ */ jsxs("div", {
								className: "ps-error",
								children: ["Couldn't draw the figure: ", fig.error]
							}),
							fig && !fig.error && /* @__PURE__ */ jsx("div", {
								className: "ps-page-wrap",
								children: /* @__PURE__ */ jsxs("div", {
									className: "ps-page",
									style: {
										width: fig.width * z,
										height: fig.height * z
									},
									children: [
										/* @__PURE__ */ jsx("div", {
											className: "ps-svg",
											dangerouslySetInnerHTML: { __html: svgString }
										}),
										/* @__PURE__ */ jsx("svg", {
											className: "ps-hit",
											width: fig.width * z,
											height: fig.height * z,
											viewBox: `0 0 ${fig.width} ${fig.height}`,
											children: [...fig.nodeMeta.entries()].map(([id, m]) => /* @__PURE__ */ jsx("circle", {
												cx: m.xy[0],
												cy: m.xy[1],
												r: Math.max(3.5, 6 / z),
												className: "ps-hit-node" + (id === selected ? " sel" : "") + (m.tip ? " tip" : ""),
												onMouseEnter: () => setHover(id),
												onMouseLeave: () => setHover(null),
												onClick: (e) => {
													e.stopPropagation();
													setSelected(id === selected ? null : id);
												}
											}, id))
										}),
										hover != null && fig.nodeMeta.get(hover) && /* @__PURE__ */ jsx("div", {
											className: "ps-tip",
											style: {
												left: fig.nodeMeta.get(hover).xy[0] * z + 10,
												top: fig.nodeMeta.get(hover).xy[1] * z - 10
											},
											children: describeNode(hover)
										})
									]
								})
							}),
							/* @__PURE__ */ jsxs("div", {
								className: "ps-zoom",
								onClick: (e) => e.stopPropagation(),
								children: [
									/* @__PURE__ */ jsx("button", {
										onClick: () => setZoom(Math.max(.1, z / 1.25)),
										children: "−"
									}),
									/* @__PURE__ */ jsxs("span", { children: [Math.round(z * 100 * (96 / 72)), "%"] }),
									/* @__PURE__ */ jsx("button", {
										onClick: () => setZoom(Math.min(8, z * 1.25)),
										children: "+"
									}),
									/* @__PURE__ */ jsx("button", {
										onClick: () => setZoom(null),
										children: "Fit"
									}),
									/* @__PURE__ */ jsx("button", {
										onClick: () => setZoom(1),
										title: "Show at physical size",
										children: "1:1"
									}),
									fig && !fig.error && /* @__PURE__ */ jsxs("span", {
										className: "ps-dim",
										children: [
											(fig.width / 72 * 25.4).toFixed(0),
											" × ",
											(fig.height / 72 * 25.4).toFixed(0),
											" mm"
										]
									})
								]
							}),
							msg && /* @__PURE__ */ jsx("div", {
								className: "ps-toast " + msg.kind,
								children: msg.text
							})
						]
					}),
					/* @__PURE__ */ jsx("aside", {
						className: "ps-right",
						onClick: (e) => e.stopPropagation(),
						children: selNode ? /* @__PURE__ */ jsx(NodePanel, {
							node: selNode,
							doc,
							spec,
							setSpec,
							addLayer,
							treeEdit,
							guessName,
							setSelected,
							describe: describeNode
						}, selNode.id) : /* @__PURE__ */ jsxs("div", {
							className: "ps-help",
							children: [
								/* @__PURE__ */ jsx("h3", { children: "Edit by clicking" }),
								/* @__PURE__ */ jsx("p", { children: "Click any node or tip on the figure to highlight, label, collapse, rotate or reroot it." }),
								/* @__PURE__ */ jsxs("p", { children: [
									"Add labels, symbols, data tracks and time scales in ",
									/* @__PURE__ */ jsx("b", { children: "Layers" }),
									". Load a CSV with tip names in the first column in ",
									/* @__PURE__ */ jsx("b", { children: "Data" }),
									"."
								] }),
								/* @__PURE__ */ jsxs("p", { children: [
									"Set the figure width in millimetres and fonts in points in ",
									/* @__PURE__ */ jsx("b", { children: "Figure" }),
									"; exports come out at that size."
								] }),
								/* @__PURE__ */ jsx("p", {
									className: "ps-dim",
									children: "Ctrl/⌘ + scroll to zoom. Your work is kept in this browser; use Project → Save to keep a file."
								})
							]
						})
					})
				]
			}),
			showPaste && /* @__PURE__ */ jsx(PasteDialog, {
				onClose: () => setShowPaste(false),
				onLoad: (t) => {
					setShowPaste(false);
					loadTreeText(t, "pasted tree");
				}
			}),
			trees && /* @__PURE__ */ jsx("div", {
				className: "ps-modal-bg",
				onClick: () => setTrees(null),
				children: /* @__PURE__ */ jsxs("div", {
					className: "ps-modal",
					onClick: (e) => e.stopPropagation(),
					children: [
						/* @__PURE__ */ jsxs("h3", { children: [
							trees.list.length,
							" trees in ",
							trees.name
						] }),
						/* @__PURE__ */ jsx("p", { children: "Showing the first. Pick another:" }),
						/* @__PURE__ */ jsx("div", {
							className: "ps-tree-list",
							children: trees.list.map((t, i) => /* @__PURE__ */ jsx("button", {
								onClick: () => {
									applyTree(t.tree, trees.name);
									setTrees(null);
								},
								children: t.name
							}, i))
						}),
						/* @__PURE__ */ jsx("button", {
							className: "ps-btn",
							onClick: () => setTrees(null),
							children: "Keep the first"
						})
					]
				})
			})
		]
	});
}
function Menu({ label, open, onToggle, children, primary, disabled }) {
	return /* @__PURE__ */ jsxs("span", {
		className: "ps-menu",
		children: [/* @__PURE__ */ jsxs("button", {
			className: "ps-btn" + (primary ? " primary" : ""),
			disabled,
			onClick: (e) => {
				e.stopPropagation();
				onToggle();
			},
			children: [label, " ▾"]
		}), open && /* @__PURE__ */ jsx("div", {
			className: "ps-menu-pop",
			onClick: (e) => e.stopPropagation(),
			children
		})]
	});
}
function PasteDialog({ onClose, onLoad }) {
	const [t, setT] = useState("");
	return /* @__PURE__ */ jsx("div", {
		className: "ps-modal-bg",
		onClick: onClose,
		children: /* @__PURE__ */ jsxs("div", {
			className: "ps-modal",
			onClick: (e) => e.stopPropagation(),
			children: [
				/* @__PURE__ */ jsx("h3", { children: "Paste a tree" }),
				/* @__PURE__ */ jsx("textarea", {
					autoFocus: true,
					value: t,
					onChange: (e) => setT(e.target.value),
					placeholder: "((A:1,B:1)90:2,C:3); or a whole NEXUS file"
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "ps-modal-actions",
					children: [/* @__PURE__ */ jsx("button", {
						className: "ps-btn",
						onClick: onClose,
						children: "Cancel"
					}), /* @__PURE__ */ jsx("button", {
						className: "ps-btn primary",
						disabled: !t.trim(),
						onClick: () => onLoad(t),
						children: "Load"
					})]
				})
			]
		})
	});
}
function Welcome({ onExample, onOpen, onPaste, showPaste, setShowPaste, loadTreeText, msg, onProject }) {
	return /* @__PURE__ */ jsxs("div", {
		className: "ps-welcome",
		children: [/* @__PURE__ */ jsxs("div", {
			className: "ps-welcome-card",
			children: [
				/* @__PURE__ */ jsxs("div", {
					className: "ps-brand big",
					children: [
						/* @__PURE__ */ jsx("img", {
							src: BASE + "favicon.svg",
							alt: ""
						}),
						/* @__PURE__ */ jsx("span", { children: "phyloScope" }),
						/* @__PURE__ */ jsx("em", { children: "2.0" })
					]
				}),
				/* @__PURE__ */ jsx("p", {
					className: "ps-lede",
					children: "Publication-quality phylogeny figures in your browser. Exports editable SVG and PDF."
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "ps-welcome-actions",
					children: [
						/* @__PURE__ */ jsx("button", {
							className: "ps-btn primary",
							onClick: onOpen,
							children: "Open a tree file"
						}),
						/* @__PURE__ */ jsx("button", {
							className: "ps-btn",
							onClick: onPaste,
							children: "Paste Newick / NEXUS"
						}),
						/* @__PURE__ */ jsx("button", {
							className: "ps-btn",
							onClick: onProject,
							children: "Open a project"
						})
					]
				}),
				/* @__PURE__ */ jsx("h4", { children: "Or start from an example (simulated data)" }),
				/* @__PURE__ */ jsx("div", {
					className: "ps-examples",
					children: EXAMPLES.map((ex) => /* @__PURE__ */ jsx("button", {
						onClick: () => onExample(ex),
						children: ex.name
					}, ex.id))
				}),
				/* @__PURE__ */ jsxs("p", {
					className: "ps-dim",
					children: ["Nothing is uploaded: trees and data stay in this browser. ", /* @__PURE__ */ jsx("a", {
						href: "?classic",
						children: "Classic viewer"
					})]
				}),
				msg && /* @__PURE__ */ jsx("div", {
					className: "ps-toast static " + msg.kind,
					children: msg.text
				})
			]
		}), showPaste && /* @__PURE__ */ jsx(PasteDialog, {
			onClose: () => setShowPaste(false),
			onLoad: (t) => {
				setShowPaste(false);
				loadTreeText(t, "pasted tree");
			}
		})]
	});
}
function FigurePanel({ spec, setSpec, ctx }) {
	const set = (path, v) => setSpec((s) => {
		const n = structuredClone(s);
		let o = n;
		const ks = path.split(".");
		ks.slice(0, -1).forEach((k) => {
			o = o[k];
		});
		o[ks[ks.length - 1]] = v;
		return n;
	}, path);
	const lay = spec.layout;
	const br = spec.branches;
	const polar = lay.type === "circular" || lay.type === "fan";
	const unrooted = lay.type === "unrooted" || lay.type === "daylight";
	return /* @__PURE__ */ jsxs("div", { children: [
		/* @__PURE__ */ jsxs(Section, {
			title: "Page",
			children: [
				/* @__PURE__ */ jsx(Row, {
					label: "Width (mm)",
					hint: "85 mm ≈ single column, 180 mm ≈ double column",
					children: /* @__PURE__ */ jsx(Num, {
						value: spec.page.widthMM,
						onChange: (v) => set("page.widthMM", v || 180),
						step: 5
					})
				}),
				/* @__PURE__ */ jsx("div", {
					className: "ps-presets",
					children: [
						[85, "1 col"],
						[120, "1.5 col"],
						[180, "2 col"]
					].map(([w, l]) => /* @__PURE__ */ jsx("button", {
						className: "ps-mini",
						onClick: () => set("page.widthMM", w),
						children: l
					}, w))
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Height (mm)",
					children: /* @__PURE__ */ jsx(Num, {
						value: spec.page.heightMM,
						onChange: (v) => set("page.heightMM", v),
						placeholder: "auto",
						step: 5
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Margin (pt)",
					children: /* @__PURE__ */ jsx(Num, {
						value: spec.page.margin,
						onChange: (v) => set("page.margin", v ?? 0)
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Background",
					children: /* @__PURE__ */ jsx(Color, {
						value: spec.page.background,
						onChange: (v) => set("page.background", v),
						allowNone: true
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Font",
					children: /* @__PURE__ */ jsx(Select, {
						value: spec.font.family,
						onChange: (v) => set("font.family", v),
						options: [
							"Helvetica",
							"Times",
							"Courier"
						]
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Base font size (pt)",
					children: /* @__PURE__ */ jsx(Num, {
						value: spec.font.size,
						onChange: (v) => set("font.size", v || 7),
						step: .5
					})
				})
			]
		}),
		/* @__PURE__ */ jsxs(Section, {
			title: "Layout",
			children: [
				/* @__PURE__ */ jsx("div", {
					className: "ps-layout-grid",
					children: [
						["rectangular", "Rectangular"],
						["roundrect", "Rounded"],
						["slanted", "Slanted"],
						["ellipse", "Curved"],
						["circular", "Circular"],
						["fan", "Fan"],
						["unrooted", "Unrooted"],
						["daylight", "Daylight"]
					].map(([k, l]) => /* @__PURE__ */ jsxs("button", {
						className: lay.type === k ? "on" : "",
						onClick: () => set("layout.type", k),
						children: [/* @__PURE__ */ jsx(LayoutIcon, { type: k }), l]
					}, k))
				}),
				!polar && !unrooted && /* @__PURE__ */ jsx(Row, {
					label: "Root on the",
					children: /* @__PURE__ */ jsx(Select, {
						value: lay.direction,
						onChange: (v) => set("layout.direction", v),
						options: [
							["right", "Left (tips right)"],
							["left", "Right (tips left)"],
							["down", "Top (tips down)"],
							["up", "Bottom (tips up)"]
						]
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Branch lengths",
					children: /* @__PURE__ */ jsx(Select, {
						value: lay.branchLengths,
						onChange: (v) => set("layout.branchLengths", v),
						options: [["lengths", "Use branch lengths"], ["cladogram", "Cladogram (tips aligned)"]]
					})
				}),
				lay.type === "fan" && /* @__PURE__ */ jsx(Row, {
					label: "Opening (°)",
					children: /* @__PURE__ */ jsx(Num, {
						value: lay.openAngle,
						onChange: (v) => set("layout.openAngle", v ?? 0),
						step: 5,
						min: 0,
						max: 340
					})
				}),
				polar && /* @__PURE__ */ jsx(Row, {
					label: "Rotation (°)",
					children: /* @__PURE__ */ jsx(Num, {
						value: lay.rotation,
						onChange: (v) => set("layout.rotation", v ?? 0),
						step: 5
					})
				}),
				polar && /* @__PURE__ */ jsx(Row, {
					label: "Empty centre (0–0.8)",
					children: /* @__PURE__ */ jsx(Num, {
						value: lay.innerRadius,
						onChange: (v) => set("layout.innerRadius", Math.max(0, Math.min(.8, v ?? 0))),
						step: .05
					})
				}),
				lay.type === "roundrect" && /* @__PURE__ */ jsx(Row, {
					label: "Corner radius (pt)",
					children: /* @__PURE__ */ jsx(Num, {
						value: lay.cornerRadius,
						onChange: (v) => set("layout.cornerRadius", v ?? 0)
					})
				}),
				lay.type === "daylight" && /* @__PURE__ */ jsx(Row, {
					label: "Daylight passes",
					children: /* @__PURE__ */ jsx(Num, {
						value: lay.daylight,
						onChange: (v) => set("layout.daylight", v ?? 0)
					})
				}),
				!polar && !unrooted && /* @__PURE__ */ jsx(Row, {
					label: "Tip spacing (pt)",
					children: /* @__PURE__ */ jsx(Num, {
						value: lay.tipSpacing,
						onChange: (v) => set("layout.tipSpacing", v),
						placeholder: "auto",
						step: .5
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Draw root edge",
					children: /* @__PURE__ */ jsx(Bool, {
						value: lay.rootEdge,
						onChange: (v) => set("layout.rootEdge", v)
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Collapsed clade size (tips)",
					children: /* @__PURE__ */ jsx(Num, {
						value: lay.collapseSlots,
						onChange: (v) => set("layout.collapseSlots", v || 2),
						step: .5
					})
				})
			]
		}),
		/* @__PURE__ */ jsxs(Section, {
			title: "Branches",
			children: [
				/* @__PURE__ */ jsx(Row, {
					label: "Width (pt)",
					children: /* @__PURE__ */ jsx(Num, {
						value: br.width,
						onChange: (v) => set("branches.width", v ?? .5),
						step: .1
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Colour",
					children: /* @__PURE__ */ jsx(Color, {
						value: br.color,
						onChange: (v) => set("branches.color", v)
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Line ends",
					children: /* @__PURE__ */ jsx(Select, {
						value: br.lineCap,
						onChange: (v) => set("branches.lineCap", v),
						options: [
							"butt",
							"round",
							"square"
						]
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Colour branches by",
					children: /* @__PURE__ */ jsx(Select, {
						value: br.colorMode,
						onChange: (v) => set("branches.colorMode", v),
						options: [
							["single", "Nothing (single colour)"],
							["asr", "Reconstructed trait"],
							["annotation", "Node annotation"]
						]
					})
				}),
				br.colorMode === "asr" && /* @__PURE__ */ jsx(Row, {
					label: "Trait",
					children: /* @__PURE__ */ jsx(Select, {
						value: br.colorColumn,
						onChange: (v) => set("branches.colorColumn", v),
						options: [["", "—"], ...ctx.columns.map((c) => [c.name, c.name])]
					})
				}),
				br.colorMode === "asr" && ctx.columns.find((c) => c.name === br.colorColumn)?.type === "discrete" && /* @__PURE__ */ jsx(Row, {
					label: "Discrete style",
					children: /* @__PURE__ */ jsx(Select, {
						value: br.discreteStyle,
						onChange: (v) => set("branches.discreteStyle", v),
						options: [["child", "State at descendant node"], ["split", "Change at branch midpoint"]]
					})
				}),
				br.colorMode === "annotation" && /* @__PURE__ */ jsx(Row, {
					label: "Annotation",
					children: /* @__PURE__ */ jsx(Select, {
						value: br.colorAnnotation,
						onChange: (v) => set("branches.colorAnnotation", v),
						options: [["", "—"], ...ctx.annotationKeys.map((k) => [k, k])]
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Dash low-support branches",
					children: /* @__PURE__ */ jsx(Bool, {
						value: br.lowSupport.enabled,
						onChange: (v) => set("branches.lowSupport.enabled", v)
					})
				}),
				br.lowSupport.enabled && /* @__PURE__ */ jsx(Row, {
					label: "Support below",
					children: /* @__PURE__ */ jsx(Num, {
						value: br.lowSupport.threshold,
						onChange: (v) => set("branches.lowSupport.threshold", v ?? .7),
						step: .05
					})
				}),
				br.lowSupport.enabled && /* @__PURE__ */ jsx(Row, {
					label: "Support from",
					children: /* @__PURE__ */ jsx(Select, {
						value: br.lowSupport.key,
						onChange: (v) => set("branches.lowSupport.key", v),
						options: [
							["auto", "Automatic"],
							["label", "Internal node labels"],
							...ctx.annotationKeys.map((k) => [k, k])
						]
					})
				}),
				br.colorMode === "asr" && /* @__PURE__ */ jsx("p", {
					className: "ps-note",
					children: "Ancestral states are estimated in the browser: maximum likelihood under Brownian motion for numeric traits, and marginal probabilities under an equal-rates Mk model for categories."
				})
			]
		}),
		/* @__PURE__ */ jsxs(Section, {
			title: "Legend",
			children: [
				/* @__PURE__ */ jsx(Row, {
					label: "Show legends",
					children: /* @__PURE__ */ jsx(Bool, {
						value: spec.legend.show,
						onChange: (v) => set("legend.show", v)
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Position",
					children: /* @__PURE__ */ jsx(Select, {
						value: spec.legend.position,
						onChange: (v) => set("legend.position", v),
						options: [["right", "Right"], ["bottom", "Bottom"]]
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Font size (pt)",
					children: /* @__PURE__ */ jsx(Num, {
						value: spec.legend.fontSize,
						onChange: (v) => set("legend.fontSize", v),
						placeholder: "figure default",
						step: .5
					})
				})
			]
		})
	] });
}
function LayoutIcon({ type }) {
	const p = {
		rectangular: "M2 12H6M6 5V19M6 5H20M6 19H14M14 15V23M14 15H22M14 23H22",
		roundrect: "M2 12H4Q6 12 6 10V7Q6 5 8 5H20M6 14V17Q6 19 8 19H14M14 17V21Q14 23 16 23H22M14 17Q14 15 16 15H22",
		slanted: "M2 12L20 5M2 12L14 19L22 15M14 19L22 23",
		ellipse: "M2 12Q2 5 20 5M2 12Q2 19 14 19Q14 15 22 15M14 19Q14 23 22 23",
		circular: "M12 13A6 6 0 1 1 11.9 13M12 13L12 3M12 13L20 18M12 13L4 18",
		fan: "M4 20L12 10L20 20M12 10L12 2",
		unrooted: "M12 12L4 5M12 12L20 5M12 12L12 22M12 12L18 17",
		daylight: "M12 12L3 8M12 12L21 8M12 12L8 21M12 12L16 21M12 12L12 3"
	}[type];
	return /* @__PURE__ */ jsx("svg", {
		viewBox: "0 0 24 26",
		className: "ps-licon",
		children: /* @__PURE__ */ jsx("path", {
			d: p,
			fill: "none",
			stroke: "currentColor",
			strokeWidth: "1.6",
			strokeLinecap: "round"
		})
	});
}
function LayersPanel({ spec, setSpec, active, setActive, addLayer, ctx }) {
	const [adding, setAdding] = useState(false);
	const layers = spec.layers;
	const setLayer = (l) => setSpec((s) => ({
		...s,
		layers: s.layers.map((x) => x.id === l.id ? l : x)
	}), "layer:" + l.id);
	const move = (id, d) => setSpec((s) => {
		const i = s.layers.findIndex((x) => x.id === id);
		const j = i + d;
		if (j < 0 || j >= s.layers.length) return s;
		const ls = [...s.layers];
		[ls[i], ls[j]] = [ls[j], ls[i]];
		return {
			...s,
			layers: ls
		};
	});
	const remove = (id) => setSpec((s) => ({
		...s,
		layers: s.layers.filter((x) => x.id !== id)
	}));
	const dup = (l) => {
		const c = {
			...structuredClone(l),
			id: makeLayer(l.type).id
		};
		setSpec((s) => ({
			...s,
			layers: [...s.layers, c]
		}));
		setActive(c.id);
	};
	const title = (l) => {
		const base = LAYER_TYPES[l.type]?.name || l.type;
		if (l.type === "cladeLabel" || l.type === "highlight") return `${base}: ${l.text || l.label || ctx.describeNode(l.nodeId)}`;
		if (l.type === "heatmap") return `${base}: ${(l.columns || []).join(", ") || "no columns"}`;
		if (l.column) return `${base}: ${l.column}`;
		return base;
	};
	return /* @__PURE__ */ jsxs("div", { children: [
		/* @__PURE__ */ jsxs("div", {
			className: "ps-add",
			children: [/* @__PURE__ */ jsx("button", {
				className: "ps-btn primary",
				onClick: () => setAdding(!adding),
				children: "+ Add layer"
			}), adding && /* @__PURE__ */ jsx("div", {
				className: "ps-add-pop",
				children: LAYER_GROUPS.map(([g, types]) => /* @__PURE__ */ jsxs("div", { children: [/* @__PURE__ */ jsx("div", {
					className: "ps-add-group",
					children: g
				}), types.map((t) => /* @__PURE__ */ jsx("button", {
					onClick: () => {
						setAdding(false);
						addLayer(t, t === "highlight" || t === "cladeLabel" ? { nodeId: ctx.selected } : {});
					},
					children: LAYER_TYPES[t].name
				}, t))] }, g))
			})]
		}),
		!layers.length && /* @__PURE__ */ jsx("p", {
			className: "ps-note",
			children: "No layers yet: the figure shows only branches."
		}),
		/* @__PURE__ */ jsx("ul", {
			className: "ps-layers",
			children: layers.map((l) => /* @__PURE__ */ jsxs("li", {
				className: (active === l.id ? "on " : "") + (l.visible ? "" : "off"),
				children: [/* @__PURE__ */ jsxs("div", {
					className: "ps-layer-head",
					onClick: () => setActive(active === l.id ? null : l.id),
					children: [
						/* @__PURE__ */ jsx("input", {
							type: "checkbox",
							checked: l.visible,
							title: "Show / hide",
							onClick: (e) => e.stopPropagation(),
							onChange: (e) => setLayer({
								...l,
								visible: e.target.checked
							})
						}),
						/* @__PURE__ */ jsx("span", {
							className: "ps-layer-title",
							children: title(l)
						}),
						/* @__PURE__ */ jsxs("span", {
							className: "ps-layer-btns",
							onClick: (e) => e.stopPropagation(),
							children: [
								/* @__PURE__ */ jsx("button", {
									title: "Move up",
									onClick: () => move(l.id, -1),
									children: "↑"
								}),
								/* @__PURE__ */ jsx("button", {
									title: "Move down",
									onClick: () => move(l.id, 1),
									children: "↓"
								}),
								/* @__PURE__ */ jsx("button", {
									title: "Duplicate",
									onClick: () => dup(l),
									children: "⧉"
								}),
								/* @__PURE__ */ jsx("button", {
									title: "Delete",
									onClick: () => remove(l.id),
									children: "✕"
								})
							]
						})
					]
				}), active === l.id && /* @__PURE__ */ jsx(LayerInspector, {
					layer: l,
					onChange: setLayer,
					ctx
				})]
			}, l.id))
		}),
		/* @__PURE__ */ jsx("p", {
			className: "ps-note",
			children: "Data tracks are drawn in list order, from the tree outwards."
		})
	] });
}
function DataPanel({ doc, setDoc, fig, onLoad, clearAsr }) {
	const t = doc.table;
	if (!t) return /* @__PURE__ */ jsxs("div", { children: [
		/* @__PURE__ */ jsx("p", { children: "Load a CSV or TSV with tip labels in the first column and one trait per column." }),
		/* @__PURE__ */ jsx("button", {
			className: "ps-btn primary",
			onClick: onLoad,
			children: "Load data table"
		}),
		/* @__PURE__ */ jsx("p", {
			className: "ps-note",
			children: "Numbers become continuous scales; text becomes categories. Missing values can be blank or NA. Matching ignores case and treats spaces and underscores alike."
		})
	] });
	const stats = fig && !fig.error ? fig.stats : null;
	const setScale = (col, patch) => {
		clearAsr();
		setDoc((d) => ({
			...d,
			spec: {
				...d.spec,
				scales: {
					...d.spec.scales,
					[col]: {
						...d.spec.scales[col] || {},
						...patch
					}
				}
			}
		}), "scale:" + col);
	};
	const setType = (col, type) => {
		clearAsr();
		setDoc((d) => {
			const cols = d.table.columns.map((c) => c.name === col ? {
				...c,
				type
			} : c);
			const rows = d.table.rows.map((r) => ({
				...r,
				[col]: r[col] == null ? null : type === "continuous" ? isNaN(Number(r[col])) ? null : Number(r[col]) : String(r[col])
			}));
			return {
				...d,
				table: {
					...d.table,
					columns: cols,
					rows
				}
			};
		});
	};
	return /* @__PURE__ */ jsxs("div", { children: [
		/* @__PURE__ */ jsxs("div", {
			className: "ps-data-head",
			children: [
				/* @__PURE__ */ jsx("b", { children: t.name || "data" }),
				/* @__PURE__ */ jsxs("span", {
					className: "ps-dim",
					children: [t.rows.length, " rows"]
				}),
				/* @__PURE__ */ jsx("button", {
					className: "ps-mini",
					onClick: onLoad,
					children: "replace"
				}),
				/* @__PURE__ */ jsx("button", {
					className: "ps-mini",
					onClick: () => download((t.name || "data").replace(/\.[^.]+$/, "") + "-edited.csv", toCSV(t), "text/csv"),
					children: "save CSV"
				}),
				/* @__PURE__ */ jsx("button", {
					className: "ps-mini",
					onClick: () => setDoc((d) => ({
						...d,
						table: null
					})),
					children: "remove"
				})
			]
		}),
		stats && /* @__PURE__ */ jsxs("p", {
			className: stats.matched < stats.total ? "ps-warn" : "ps-ok",
			children: [
				stats.matched,
				" of ",
				stats.total,
				" tips matched a row.",
				stats.unmatched.length ? ` ${stats.unmatched.length} rows match no tip.` : ""
			]
		}),
		stats?.unmatched?.length > 0 && /* @__PURE__ */ jsxs("details", {
			className: "ps-unmatched",
			children: [
				/* @__PURE__ */ jsx("summary", { children: "Rows with no matching tip" }),
				stats.unmatched.slice(0, 50).join(", "),
				stats.unmatched.length > 50 ? " …" : ""
			]
		}),
		t.columns.filter((c) => c.type !== "key").map((c) => /* @__PURE__ */ jsx(ColumnCard, {
			col: c,
			table: t,
			sc: doc.spec.scales[c.name] || {},
			setScale: (p) => setScale(c.name, p),
			setType: (ty) => setType(c.name, ty)
		}, c.name))
	] });
}
function ColumnCard({ col, table, sc, setScale, setType }) {
	const scale = makeColorScale(table.rows.map((r) => r[col.name]), col.type, sc);
	return /* @__PURE__ */ jsxs(Section, {
		title: col.name,
		open: false,
		right: /* @__PURE__ */ jsx("span", {
			className: "ps-dim",
			children: col.type === "continuous" ? "numeric" : `${scale.levels.length} categories`
		}),
		children: [
			/* @__PURE__ */ jsx(Row, {
				label: "Type",
				children: /* @__PURE__ */ jsx(Select, {
					value: col.type,
					onChange: setType,
					options: [["continuous", "Numeric (continuous)"], ["discrete", "Categories (discrete)"]]
				})
			}),
			col.type === "continuous" ? /* @__PURE__ */ jsxs(Fragment, { children: [
				/* @__PURE__ */ jsx(Row, {
					label: "Palette",
					children: /* @__PURE__ */ jsx(Select, {
						value: sc.palette || "viridis",
						onChange: (v) => setScale({ palette: v }),
						options: Object.keys(SEQUENTIAL)
					})
				}),
				/* @__PURE__ */ jsx("div", {
					className: "ps-ramp",
					style: { background: `linear-gradient(to right, ${[
						0,
						.25,
						.5,
						.75,
						1
					].map((x) => SEQUENTIAL[sc.palette || "viridis"](sc.reverse ? 1 - x : x)).join(",")})` }
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Reverse",
					children: /* @__PURE__ */ jsx(Bool, {
						value: sc.reverse,
						onChange: (v) => setScale({ reverse: v })
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Log scale",
					hint: "Colours and ancestral states use log10 values",
					children: /* @__PURE__ */ jsx(Bool, {
						value: sc.log,
						onChange: (v) => setScale({ log: v })
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Min",
					children: /* @__PURE__ */ jsx(Num, {
						value: sc.min,
						onChange: (v) => setScale({ min: v }),
						placeholder: String(scale.min)
					})
				}),
				/* @__PURE__ */ jsx(Row, {
					label: "Max",
					children: /* @__PURE__ */ jsx(Num, {
						value: sc.max,
						onChange: (v) => setScale({ max: v }),
						placeholder: String(scale.max)
					})
				})
			] }) : /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx(Row, {
				label: "Palette",
				children: /* @__PURE__ */ jsx(Select, {
					value: sc.palette || "Okabe-Ito",
					onChange: (v) => setScale({
						palette: v,
						colors: {}
					}),
					options: Object.keys(QUALITATIVE)
				})
			}), scale.levels.map((lv, i) => /* @__PURE__ */ jsxs("div", {
				className: "ps-level",
				children: [
					/* @__PURE__ */ jsx(Color, {
						value: scale.map[lv],
						onChange: (v) => setScale({ colors: {
							...sc.colors || {},
							[lv]: v
						} })
					}),
					/* @__PURE__ */ jsx("span", {
						className: "ps-level-name",
						children: lv
					}),
					/* @__PURE__ */ jsxs("span", {
						className: "ps-layer-btns",
						children: [/* @__PURE__ */ jsx("button", {
							disabled: i === 0,
							onClick: () => {
								const L = [...scale.levels];
								[L[i - 1], L[i]] = [L[i], L[i - 1]];
								setScale({ levels: L });
							},
							children: "↑"
						}), /* @__PURE__ */ jsx("button", {
							disabled: i === scale.levels.length - 1,
							onClick: () => {
								const L = [...scale.levels];
								[L[i + 1], L[i]] = [L[i], L[i + 1]];
								setScale({ levels: L });
							},
							children: "↓"
						})]
					})
				]
			}, lv))] }),
			/* @__PURE__ */ jsx(Row, {
				label: "Missing data colour",
				children: /* @__PURE__ */ jsx(Color, {
					value: sc.na || "#D9D9D9",
					onChange: (v) => setScale({ na: v })
				})
			})
		]
	});
}
function NodePanel({ node, doc, spec, setSpec, addLayer, treeEdit, guessName, setSelected, describe }) {
	const tip = isTip(node);
	const tips = tip ? [node] : descendantTips(node);
	const isCollapsed = spec.collapsed?.[node.id];
	const support = supportOf(node);
	const scale = spec.scaled?.[node.id] || 1;
	const anns = node.annotations ? Object.entries(node.annotations) : [];
	const [rename, setRename] = useState(node.name);
	return /* @__PURE__ */ jsxs("div", {
		className: "ps-node",
		children: [
			/* @__PURE__ */ jsx("h3", { children: tip ? "Tip" : "Clade" }),
			/* @__PURE__ */ jsx("p", {
				className: "ps-node-desc",
				children: describe(node.id)
			}),
			/* @__PURE__ */ jsxs("dl", {
				className: "ps-dl",
				children: [
					node.length != null && /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("dt", { children: "Branch length" }), /* @__PURE__ */ jsx("dd", { children: +node.length.toPrecision(4) })] }),
					support != null && /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("dt", { children: "Support" }), /* @__PURE__ */ jsx("dd", { children: support })] }),
					anns.slice(0, 6).map(([k, v]) => /* @__PURE__ */ jsxs("div", {
						className: "ps-dl-row",
						children: [/* @__PURE__ */ jsx("dt", { children: k }), /* @__PURE__ */ jsx("dd", { children: Array.isArray(v) ? `${v.map((x) => +Number(x).toPrecision(4)).join(" – ")}` : String(v) })]
					}, k))
				]
			}),
			tip ? /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx(Row, {
				label: "Name",
				children: /* @__PURE__ */ jsx(Text, {
					value: rename,
					onChange: setRename
				})
			}), /* @__PURE__ */ jsxs("div", {
				className: "ps-actions",
				children: [
					/* @__PURE__ */ jsx("button", {
						className: "ps-btn",
						disabled: rename === node.name || !rename,
						onClick: () => treeEdit((t) => {
							const c = structuredClone(t);
							findById(c, node.id).name = rename;
							return c;
						}),
						children: "Rename"
					}),
					/* @__PURE__ */ jsx("button", {
						className: "ps-btn",
						onClick: () => addLayer("highlight", {
							nodeId: node.id,
							label: node.name
						}),
						children: "Highlight"
					}),
					/* @__PURE__ */ jsx("button", {
						className: "ps-btn danger",
						onClick: () => {
							treeEdit((t) => dropTips(t, [node.name]), false);
						},
						children: "Drop tip"
					})
				]
			})] }) : /* @__PURE__ */ jsxs("div", {
				className: "ps-actions",
				children: [
					/* @__PURE__ */ jsx("button", {
						className: "ps-btn",
						onClick: () => addLayer("highlight", {
							nodeId: node.id,
							label: guessName(node)
						}),
						children: "Highlight clade"
					}),
					/* @__PURE__ */ jsx("button", {
						className: "ps-btn",
						onClick: () => addLayer("highlight", {
							nodeId: node.id,
							style: "branches",
							fill: "#D55E00",
							label: guessName(node)
						}),
						children: "Colour branches"
					}),
					/* @__PURE__ */ jsx("button", {
						className: "ps-btn",
						onClick: () => addLayer("cladeLabel", {
							nodeId: node.id,
							text: guessName(node),
							italic: guessName(node) !== "Clade"
						}),
						children: "Label clade"
					}),
					isCollapsed ? /* @__PURE__ */ jsx("button", {
						className: "ps-btn",
						onClick: () => setSpec((s) => {
							const c = { ...s.collapsed };
							delete c[node.id];
							return {
								...s,
								collapsed: c
							};
						}),
						children: "Expand"
					}) : /* @__PURE__ */ jsx("button", {
						className: "ps-btn",
						onClick: () => setSpec((s) => ({
							...s,
							collapsed: {
								...s.collapsed,
								[node.id]: { label: `${guessName(node) === "Clade" ? "Clade" : guessName(node)} (${tips.length})` }
							}
						})),
						children: "Collapse"
					}),
					isCollapsed && /* @__PURE__ */ jsx(Row, {
						label: "Collapsed label",
						children: /* @__PURE__ */ jsx(Text, {
							value: isCollapsed.label,
							onChange: (v) => setSpec((s) => ({
								...s,
								collapsed: {
									...s.collapsed,
									[node.id]: {
										...s.collapsed[node.id],
										label: v
									}
								}
							}), "coll:" + node.id)
						})
					}),
					isCollapsed && /* @__PURE__ */ jsx(Row, {
						label: "Triangle fill",
						children: /* @__PURE__ */ jsx(Color, {
							value: isCollapsed.fill || "#BDBDBD",
							onChange: (v) => setSpec((s) => ({
								...s,
								collapsed: {
									...s.collapsed,
									[node.id]: {
										...s.collapsed[node.id],
										fill: v
									}
								}
							}), "collf:" + node.id)
						})
					}),
					/* @__PURE__ */ jsx("button", {
						className: "ps-btn",
						onClick: () => treeEdit((t) => rotate(t, node.id)),
						children: "Rotate (swap children)"
					}),
					/* @__PURE__ */ jsx("button", {
						className: "ps-btn",
						onClick: () => treeEdit((t) => reroot(t, node.id, .5), false),
						children: "Reroot on this branch"
					}),
					/* @__PURE__ */ jsx("button", {
						className: "ps-btn",
						onClick: () => treeEdit((t) => extract(t, node.id), false),
						children: "Keep only this clade"
					}),
					/* @__PURE__ */ jsx(Row, {
						label: "Scale clade spacing",
						hint: "Make this clade take more or less vertical space",
						children: /* @__PURE__ */ jsx(Num, {
							value: scale,
							step: .25,
							min: .1,
							onChange: (v) => setSpec((s) => ({
								...s,
								scaled: {
									...s.scaled,
									[node.id]: v || 1
								}
							}), "scale:" + node.id)
						})
					})
				]
			}),
			/* @__PURE__ */ jsx("button", {
				className: "ps-link",
				onClick: () => setSelected(null),
				children: "Clear selection"
			}),
			!tip && /* @__PURE__ */ jsx("p", {
				className: "ps-dim",
				children: "Reroot and “Keep only” change the tree itself; Undo reverses them."
			}),
			doc.table && tip && /* @__PURE__ */ jsx(TipData, {
				doc,
				name: node.name
			})
		]
	});
}
function TipData({ doc, name }) {
	const norm = (s) => String(s).trim().toLowerCase().replace(/[\s_]+/g, "_");
	const row = doc.table.rows.find((r) => norm(r[doc.table.key]) === norm(name));
	if (!row) return /* @__PURE__ */ jsx("p", {
		className: "ps-warn",
		children: "No data row for this tip."
	});
	return /* @__PURE__ */ jsx("dl", {
		className: "ps-dl",
		children: doc.table.columns.filter((c) => c.type !== "key").map((c) => /* @__PURE__ */ jsxs("div", {
			className: "ps-dl-row",
			children: [/* @__PURE__ */ jsx("dt", { children: c.name }), /* @__PURE__ */ jsx("dd", { children: row[c.name] == null ? "NA" : String(row[c.name]) })]
		}, c.name))
	});
}
//#endregion
export { Studio, act, createRoot };
