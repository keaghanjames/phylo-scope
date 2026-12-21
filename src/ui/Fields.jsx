import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

export function Row({ label, children, hint }) {
  return (
    <label className="ps-row" title={hint || ""}>
      <span className="ps-row-label">{label}</span>
      <span className="ps-row-ctl">{children}</span>
    </label>
  );
}

// Numeric control: a slider for quick changes plus a box to type an exact value.
// Typed values may go beyond the slider's range; the slider then stretches to include them.
export function Num({ value, onChange, step = 1, min = 0, max = 100, placeholder, slider = true }) {
  const [draft, setDraft] = useState(null);
  const decimals = String(step).includes(".") ? String(step).split(".")[1].length : 0;
  const tidy = (v) => String(+Number(v).toFixed(Math.max(decimals, 2)));
  const shown = draft ?? (value == null ? "" : tidy(value));
  const lo = value != null ? Math.min(min, value) : min;
  const hi = value != null ? Math.max(max, value) : max;
  return (
    <span className="ps-num-wrap">
      {slider && (
        <input type="range" className={"ps-slider" + (value == null ? " auto" : "")} min={lo} max={hi} step={step}
          value={value ?? lo} title={value == null && placeholder ? placeholder : undefined}
          onChange={(e) => { setDraft(null); onChange(Number(e.target.value)); }} />
      )}
      <input className="ps-input ps-num" type="text" inputMode="decimal" placeholder={placeholder}
        value={shown}
        onChange={(e) => {
          const t = e.target.value;
          setDraft(t);
          if (t.trim() === "") onChange(null);
          else if (!isNaN(Number(t))) onChange(Number(t));
        }}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        onBlur={() => setDraft(null)} />
    </span>
  );
}

export function Text({ value, onChange, placeholder }) {
  return <input className="ps-input" type="text" value={value ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

export function Bool({ value, onChange }) {
  return <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />;
}

export function Select({ value, onChange, options, numeric }) {
  const opts = options.map((o) => (Array.isArray(o) ? o : [o, o]));
  return (
    <select className="ps-input" value={value ?? ""} onChange={(e) => onChange(numeric ? Number(e.target.value) : e.target.value === "" ? null : e.target.value)}>
      {opts.map(([v, l]) => <option key={String(v)} value={v ?? ""}>{l}</option>)}
    </select>
  );
}

export function Color({ value, onChange, allowNone = false }) {
  const none = !value || value === "none";
  // Keep what's being typed until it's a full colour, so the box can be typed in by hand
  const [draft, setDraft] = useState(null);
  return (
    <span className="ps-color">
      <input type="color" value={none ? "#000000" : value} disabled={none && allowNone} onChange={(e) => onChange(e.target.value.toUpperCase())} />
      <input className="ps-input ps-hex" value={draft ?? (none ? "none" : value)} onBlur={() => setDraft(null)} onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        let v = raw.trim();
        if (/^[0-9a-fA-F]{6}$/.test(v)) v = "#" + v;
        if (allowNone && (v === "" || v === "none")) onChange("none");
        else if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toUpperCase());
      }} />
      {allowNone && <button type="button" className="ps-mini" onClick={() => onChange(none ? "#000000" : "none")}>{none ? "add" : "none"}</button>}
    </span>
  );
}

export function Section({ title, children, right, open: open0 = true }) {
  const [open, setOpen] = useState(open0);
  return (
    <div className="ps-section">
      <div className="ps-section-head" onClick={() => setOpen(!open)}>
        <span className="ps-caret">{open ? <ChevronDown className="ps-ico" /> : <ChevronRight className="ps-ico" />}</span><span>{title}</span>
        <span className="ps-section-right" onClick={(e) => e.stopPropagation()}>{right}</span>
      </div>
      {open && <div className="ps-section-body">{children}</div>}
    </div>
  );
}
