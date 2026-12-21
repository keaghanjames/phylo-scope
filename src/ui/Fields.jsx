import { useState } from "react";

export function Row({ label, children, hint }) {
  return (
    <label className="ps-row" title={hint || ""}>
      <span className="ps-row-label">{label}</span>
      <span className="ps-row-ctl">{children}</span>
    </label>
  );
}

export function Num({ value, onChange, step = 1, min, max, placeholder }) {
  const [draft, setDraft] = useState(null);
  const shown = draft ?? (value == null ? "" : String(value));
  return (
    <input className="ps-input ps-num" type="number" step={step} min={min} max={max} placeholder={placeholder}
      value={shown}
      onChange={(e) => {
        setDraft(e.target.value);
        if (e.target.value === "") onChange(null);
        else if (!isNaN(Number(e.target.value))) onChange(Number(e.target.value));
      }}
      onBlur={() => setDraft(null)} />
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
  return (
    <span className="ps-color">
      <input type="color" value={none ? "#000000" : value} disabled={none && allowNone} onChange={(e) => onChange(e.target.value.toUpperCase())} />
      <input className="ps-input ps-hex" value={none ? "none" : value} onChange={(e) => {
        const v = e.target.value.trim();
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
        <span className="ps-caret">{open ? "▾" : "▸"}</span><span>{title}</span>
        <span className="ps-section-right" onClick={(e) => e.stopPropagation()}>{right}</span>
      </div>
      {open && <div className="ps-section-body">{children}</div>}
    </div>
  );
}
