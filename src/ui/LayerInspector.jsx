import { LAYER_FIELDS } from "./schemas.js";
import { Row, Num, Text, Bool, Select, Color } from "./Fields.jsx";
import SilhouettePicker from "./SilhouettePicker.jsx";
import { X } from "lucide-react";

export default function LayerInspector({ layer, onChange, ctx }) {
  const fields = LAYER_FIELDS[layer.type] || [];
  const set = (k, v) => onChange({ ...layer, [k]: v });
  if (layer.type === "silhouette") {
    // the picker sets several keys at once (image + search)
    const setMany = (patch) => onChange({ ...layer, ...patch });
    return (
      <div className="ps-inspector">
        <SilhouettePicker layer={layer} onChange={setMany} hint={ctx.nameForNode(layer.nodeId)} />
        {fields.filter((f) => f.type !== "silhouette" && (!f.when || f.when(layer))).map((f) => (
          <Field key={f.key} f={f} value={layer[f.key]} set={(v) => set(f.key, v)} ctx={ctx} layer={layer} />
        ))}
      </div>
    );
  }
  return (
    <div className="ps-inspector">
      {fields.filter((f) => !f.when || f.when(layer)).map((f) => (
        <Field key={f.key} f={f} value={layer[f.key]} set={(v) => set(f.key, v)} ctx={ctx} layer={layer} />
      ))}
    </div>
  );
}

function Field({ f, value, set, ctx, layer }) {
  const cols = ctx.columns || [];
  switch (f.type) {
    case "number": return <Row label={f.label}><Num value={value} onChange={set} step={f.step} min={f.min} max={f.max} placeholder={f.placeholder} /></Row>;
    case "text": return <Row label={f.label}><Text value={value} onChange={set} placeholder={f.placeholder} /></Row>;
    case "textarea": return <div className="ps-row ps-row-stack"><label className="ps-row-label">{f.label}</label><textarea className="ps-input ps-textarea" rows={4} value={value ?? ""} onChange={(e) => set(e.target.value)} /></div>;
    case "bool": return <Row label={f.label}><Bool value={value} onChange={set} /></Row>;
    case "select": return <Row label={f.label}><Select value={value} onChange={set} options={f.options} numeric={f.numeric} /></Row>;
    case "color": return <Row label={f.label}><Color value={value} onChange={set} /></Row>;
    case "colorOrNone": return <Row label={f.label}><Color value={value} onChange={set} allowNone /></Row>;
    case "column": return <Row label={f.label}><Select value={value} onChange={set} options={[["", "—"], ...cols.map((c) => [c.name, c.name])]} /></Row>;
    case "columnNum": return <Row label={f.label}><Select value={value} onChange={set} options={[["", "—"], ...cols.filter((c) => c.type === "continuous").map((c) => [c.name, c.name])]} /></Row>;
    case "ancColumn": return <Row label={f.label}><Select value={value} onChange={set} options={[["", ctx.ancColumns?.length ? "— " + (f.placeholder || "none") + " —" : "load a file in Data first"], ...(ctx.ancColumns || []).map((c) => [c, c])]} /></Row>;
    case "columnCat": return <Row label={f.label}><Select value={value} onChange={set} options={[["", "—"], ...cols.filter((c) => c.type === "discrete").map((c) => [c.name, c.name])]} /></Row>;
    case "annotationKey": return <Row label={f.label}><Select value={value} onChange={set} options={[...(f.auto ? [["auto", "Automatic"]] : [["", "—"]]), ...(layer.type === "supportSymbols" ? [["label", "Internal node labels"]] : []), ...ctx.annotationKeys.map((k) => [k, k])]} /></Row>;
    case "columns":
      if (!cols.length) return <div className="ps-note">Load a data table to choose columns.</div>;
      return (
        <div className="ps-field-block">
          <div className="ps-row-label">{f.label}</div>
          <div className="ps-checklist">
            {cols.map((c) => (
              <label key={c.name}><input type="checkbox" checked={(value || []).includes(c.name)} onChange={(e) => {
                const cur = value || [];
                set(e.target.checked ? [...cur, c.name] : cur.filter((x) => x !== c.name));
              }} /> {c.name} <span className="ps-dim">{c.type === "continuous" ? "num" : "cat"}</span></label>
            ))}
          </div>
        </div>
      );
    case "multi":
      return (
        <div className="ps-field-block">
          <div className="ps-row-label">{f.label}</div>
          <div className="ps-checklist">
            {f.options.map(([v, l]) => (
              <label key={v}><input type="checkbox" checked={(value || []).includes(v)} onChange={(e) => {
                const cur = value || [];
                const next = e.target.checked ? [...cur, v] : cur.filter((x) => x !== v);
                set(f.options.map((o) => o[0]).filter((o) => next.includes(o)));
              }} /> {l}</label>
            ))}
          </div>
        </div>
      );
    case "node":
      return (
        <Row label={f.label}>
          <span className="ps-node-pick">
            <span className="ps-dim">{ctx.describeNode(value)}</span>
            <button type="button" className="ps-mini" disabled={ctx.selected == null} onClick={() => set(ctx.selected)}>use selected</button>
          </span>
        </Row>
      );
    case "thresholds":
      return (
        <div className="ps-field-block">
          <div className="ps-row-label">{f.label} <span className="ps-dim">(support ≥ min)</span></div>
          {(value || []).map((t, i) => (
            <div className="ps-thr" key={i}>
              <Num value={t.min} step={0.01} min={0} max={1} onChange={(v) => set(value.map((x, j) => (j === i ? { ...x, min: v ?? 0 } : x)))} />
              <Color value={t.fill} onChange={(v) => set(value.map((x, j) => (j === i ? { ...x, fill: v } : x)))} />
              <Text value={t.label} onChange={(v) => set(value.map((x, j) => (j === i ? { ...x, label: v } : x)))} />
              <button type="button" className="ps-mini" onClick={() => set(value.filter((_, j) => j !== i))} title="Remove"><X className="ps-ico" /></button>
            </div>
          ))}
          <button type="button" className="ps-mini" onClick={() => set([...(value || []), { min: 0.5, fill: "#FFFFFF", label: "0.50–0.70" }])}>+ class</button>
        </div>
      );
    case "links":
      return (
        <div className="ps-field-block">
          <div className="ps-row-label">{f.label}</div>
          {(value || []).map((lk, i) => (
            <div className="ps-thr" key={i}>
              <Select value={lk.from} options={ctx.tipNames} onChange={(v) => set(value.map((x, j) => (j === i ? { ...x, from: v } : x)))} />
              <span>→</span>
              <Select value={lk.to} options={ctx.tipNames} onChange={(v) => set(value.map((x, j) => (j === i ? { ...x, to: v } : x)))} />
              <button type="button" className="ps-mini" onClick={() => set(value.filter((_, j) => j !== i))} title="Remove"><X className="ps-ico" /></button>
            </div>
          ))}
          <button type="button" className="ps-mini" onClick={() => set([...(value || []), { from: ctx.tipNames[0], to: ctx.tipNames[ctx.tipNames.length - 1] }])}>+ link</button>
        </div>
      );
    default: return null;
  }
}
