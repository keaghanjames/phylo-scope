// CSV / TSV parsing with type detection. First column = key (tip label or node id).

const NA_RE = /^(NA|N\/A|n\/a|na|null|NULL|NaN|-|\?)$/;

export function parseDelimited(text) {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/)[0] || "";
  const delim = (firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length ? "\t"
    : (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : ",";
  const rows = [];
  let row = []; let cur = ""; let q = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (q) {
      if (c === '"') { if (clean[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
      continue;
    }
    if (c === '"') { q = true; continue; }
    if (c === delim) { row.push(cur); cur = ""; continue; }
    if (c === "\n" || c === "\r") {
      if (c === "\r" && clean[i + 1] === "\n") i++;
      row.push(cur); cur = "";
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
  const columns = headers.map((h, i) => ({ name: h, type: i === 0 ? "key" : detectType(records.map((r) => r[h])) }));
  // coerce numerics
  columns.forEach((c) => {
    if (c.type === "continuous") records.forEach((r) => { if (r[c.name] != null) r[c.name] = Number(r[c.name]); });
  });
  return { key: headers[0], columns, rows: records };
}

export function detectType(values) {
  const v = values.filter((x) => x != null);
  if (!v.length) return "discrete";
  const allNum = v.every((x) => !isNaN(Number(x)));
  if (!allNum) return "discrete";
  // integers with very few levels behave like categories (e.g. 0/1 states)
  const uniq = new Set(v);
  if (uniq.size <= 2 && v.every((x) => /^-?\d+$/.test(String(x)))) return "discrete";
  return "continuous";
}

export function toCSV(table) {
  const esc = (v) => (v == null ? "NA" : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
  const cols = table.columns.map((c) => c.name);
  return [cols.join(","), ...table.rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}
