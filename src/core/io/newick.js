// Newick parser / writer with support for quoted labels, comments,
// BEAST / NHX style [&key=value,...] annotations and root edges.

export function parseAnnotationContent(str) {
  // str is the text after "[&" and before "]"; NHX "&NHX:a=b:c=d" also supported
  const out = {};
  str = str.replace(/^&+/, "");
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
    if (j >= str.length || str[j] === ",") { if (key) out[key] = true; j++; continue; }
    j++; // skip '='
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
    } else if (str[j] === '"' || str[j] === "'") {
      const q = str[j++];
      while (j < str.length && str[j] !== q) val += str[j++];
      j++;
    } else {
      while (j < str.length && str[j] !== ",") val += str[j++];
    }
    if (key) out[key] = coerce(val.trim());
    if (str[j] === ",") j++;
  }
  return out;
}

function coerce(v) {
  if (typeof v !== "string") return v;
  if (v.startsWith("{") && v.endsWith("}")) {
    const parts = splitTop(v.slice(1, -1));
    return parts.map((p) => coerce(p.trim()));
  }
  if (v !== "" && !isNaN(Number(v))) return Number(v);
  return v.replace(/^["']|["']$/g, "");
}

function splitTop(s) {
  const out = []; let depth = 0; let cur = "";
  for (const c of s) {
    if (c === "{") depth++;
    if (c === "}") depth--;
    if (c === "," && depth === 0) { out.push(cur); cur = ""; } else cur += c;
  }
  if (cur !== "") out.push(cur);
  return out;
}

export function parseNewick(input) {
  const s = input.trim();
  let i = 0;
  const n = s.length;

  function skipWs() { while (i < n && /\s/.test(s[i])) i++; }

  function readComments(node) {
    skipWs();
    while (s[i] === "[") {
      let depth = 0; let content = "";
      // nested brackets allowed
      while (i < n) {
        const c = s[i++];
        if (c === "[") { depth++; if (depth === 1) continue; }
        if (c === "]") { depth--; if (depth === 0) break; }
        content += c;
      }
      if (content.startsWith("&") && node) {
        node.annotations = Object.assign(node.annotations || {}, parseAnnotationContent(content.slice(1)));
      }
      skipWs();
    }
  }

  function readLabel() {
    skipWs();
    if (s[i] === "'" || s[i] === '"') {
      const q = s[i++]; let out = "";
      while (i < n) {
        if (s[i] === q) {
          if (s[i + 1] === q) { out += q; i += 2; continue; }
          i++; break;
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
    const node = { name: "", length: null, children: [], annotations: null };
    skipWs();
    readComments(null);
    if (s[i] === "(") {
      i++;
      node.children.push(parseNode());
      skipWs();
      while (s[i] === ",") { i++; node.children.push(parseNode()); skipWs(); }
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
  if (typeof v === "string" && /[,=\s]/.test(v)) return '"' + v + '"';
  return String(v);
}

export function toNewick(node, opts = {}) {
  const withAnn = opts.annotations !== false;
  function rec(nd) {
    let out = "";
    if (nd.children && nd.children.length) out += "(" + nd.children.map(rec).join(",") + ")";
    out += quoteLabel(nd.name);
    if (withAnn && nd.annotations && Object.keys(nd.annotations).length) {
      out += "[&" + Object.entries(nd.annotations).map(([k, v]) => k + "=" + fmtAnnotationValue(v)).join(",") + "]";
    }
    if (nd.length != null) out += ":" + nd.length;
    return out;
  }
  return rec(node) + ";";
}
