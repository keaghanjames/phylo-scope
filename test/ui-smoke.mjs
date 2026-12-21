// UI smoke test: mounts the studio in jsdom, loads an example, clicks through common edits and exports.
// Run: npm run test:ui
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";

execSync("npx vite build --ssr test/ui-smoke.entry.jsx --outDir .test-build --emptyOutDir --logLevel error", { stdio: "inherit" });

const dom = new JSDOM("<!doctype html><html><body><div id=root></div></body></html>", { url: "http://localhost/phylo-scope/", pretendToBeVisual: true });
const w = dom.window;
for (const k of ["window", "document", "HTMLElement", "Node", "Event", "MouseEvent", "KeyboardEvent", "getComputedStyle", "localStorage", "Blob", "URL", "DOMParser", "Image"]) {
  try { globalThis[k] = w[k]; } catch { Object.defineProperty(globalThis, k, { value: w[k], configurable: true }); }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class { constructor(cb) { this.cb = cb; } observe() { this.cb([{ contentRect: { width: 1000, height: 800 } }]); } disconnect() {} };
w.ResizeObserver = globalThis.ResizeObserver;
const downloads = [];
w.URL.createObjectURL = (b) => { downloads.push(b); return "blob:x"; };
w.URL.revokeObjectURL = () => {};
w.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
globalThis.fetch = async (u) => ({ text: async () => readFileSync("public/" + String(u).replace(/^.*?examples\//, "examples/"), "utf8") });
w.confirm = () => true;

const { createRoot, act, Studio } = await import("../.test-build/ui-smoke.entry.js");
const React = await import("react");
const root = createRoot(document.getElementById("root"));
await act(async () => root.render(React.createElement(Studio)));

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const btn = (text) => $$("button").find((b) => b.textContent.trim() === text);
const click = async (el) => { assert.ok(el, "element exists"); await act(async () => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); }); };
const pick = async (el) => { await click($(".ps-canvas")); await click(el); };
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

// welcome screen -> example
assert.ok($(".ps-welcome"), "welcome screen shows");
await click($$(".ps-examples button")[0]);
await tick(); await tick();
assert.ok($(".ps-page svg"), "figure svg rendered");
const svg0 = $(".ps-svg").innerHTML;
assert.ok(svg0.includes('id="tip-labels"') && svg0.includes('id="heatmap"') && svg0.includes('id="geological-timescale"'), "example layers present");
console.log("ok example loads; nodes:", $$(".ps-hit-node").length);

// select an internal node and collapse it
const internal = $$(".ps-hit-node:not(.tip)")[3];
await click(internal);
assert.ok($(".ps-node"), "node panel opens");
await click(btn("Collapse"));
assert.ok($(".ps-svg").innerHTML.includes('id="collapsed-clades"'), "collapsed triangle drawn");
console.log("ok collapse");
// undo
await click(btn("↶ Undo"));
assert.ok(!$(".ps-svg").innerHTML.includes('id="collapsed-clades"'), "undo removes collapse");
console.log("ok undo");
// label clade via node panel
await pick($$(".ps-hit-node:not(.tip)")[3]);
await click(btn("Label clade"));
assert.ok($$(".ps-layers li").some((li) => li.textContent.includes("Clade label")), "clade label layer added");
// rotate + reroot
await pick($$(".ps-hit-node:not(.tip)")[3]);
await click(btn("Rotate (swap children)"));
await pick($$(".ps-hit-node:not(.tip)")[5]);
await click(btn("Reroot on this branch"));
assert.ok($(".ps-page svg"), "still renders after reroot");
console.log("ok rotate/reroot");

// figure tab: switch layouts
await click(btn("Figure"));
for (const name of ["Circular", "Fan", "Slanted", "Unrooted", "Daylight", "Rounded", "Curved", "Elliptic", "Rectangular"]) {
  await click($$(".ps-layout-grid button").find((b) => b.textContent.includes(name)));
  assert.ok($(".ps-page svg") && !$(".ps-error"), "renders layout " + name);
}
console.log("ok layouts");
// numeric controls are a slider plus a text box (no spinner arrows)
assert.equal($$('input[type="number"]').length, 0, "no spinner inputs");
const widthRow = $$(".ps-row").find((r) => r.textContent.startsWith("Width (pt)"));
const range = widthRow.querySelector('input[type="range"]');
assert.ok(range && widthRow.querySelector('input[type="text"]'), "slider and box");
await act(async () => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value").set;
  setter.call(range, "2"); range.dispatchEvent(new w.Event("input", { bubbles: true }));
});
assert.ok($(".ps-svg").innerHTML.includes('stroke-width="2"'), "slider changes branch width");
assert.equal(widthRow.querySelector('input[type="text"]').value, "2", "box follows the slider");
console.log("ok sliders");

// layers tab: add each layer type
await click(btn("Layers"));
await click(btn("+ Add layer"));
const types = $$(".ps-add-pop button").map((b) => b.textContent);
for (const t of types) {
  if (!$(".ps-add-pop")) await click(btn("+ Add layer"));
  await click($$(".ps-add-pop button").find((b) => b.textContent === t));
  assert.ok(!$(".ps-error"), "renders after adding " + t);
}
console.log("ok added", types.length, "layer types");

// data tab
await click(btn("Data"));
assert.ok($(".ps-ok") || $(".ps-warn"), "match summary shows");
console.log("ok data:", ($(".ps-ok") || $(".ps-warn")).textContent);
// rename a column
await click($$(".ps-section-head").find((h) => h.textContent.includes("habitat")));
const nameInput = $$(".ps-row").find((r) => r.textContent.startsWith("Name"))?.querySelector("input");
assert.ok(nameInput, "column name field");
await act(async () => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value").set;
  setter.call(nameInput, "Habitat type");
  nameInput.dispatchEvent(new w.Event("input", { bubbles: true }));
});
await act(async () => { nameInput.dispatchEvent(new w.FocusEvent("focusout", { bubbles: true })); });
assert.ok($(".ps-svg").innerHTML.includes(">Habitat type<"), "renamed column shows in the figure");
console.log("ok rename column");
// relabel a category
const lvl = $$(".ps-level input.ps-level-name").find((i) => i.value === "Forest");
assert.ok(lvl, "category label field");
await act(async () => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value").set;
  setter.call(lvl, "Closed forest");
  lvl.dispatchEvent(new w.Event("input", { bubbles: true }));
});
await act(async () => { lvl.dispatchEvent(new w.FocusEvent("focusout", { bubbles: true })); });
assert.ok($(".ps-svg").innerHTML.includes(">Closed forest<"), "relabelled category shows in the legend");
console.log("ok relabel category");

// export SVG
await click(btn("Export ▾"));
await click($$(".ps-menu-pop button").find((b) => b.textContent.startsWith("SVG")));
assert.ok(downloads.some((d) => typeof d === "string" && d.endsWith(".svg")), "svg downloaded");
console.log("ok export svg");
await click(btn("Export ▾"));
await click($$(".ps-menu-pop button").find((b) => b.textContent.startsWith("R code")));
assert.ok(downloads.some((d) => typeof d === "string" && d.endsWith("-ggtree.R")), "R script downloaded");
console.log("ok export R code");

// all examples
for (let i = 0; i < 7; i++) {
  await click(btn("Examples ▾"));
  await click($$(".ps-menu-pop button")[i]);
  await tick(); await tick();
  assert.ok($(".ps-page svg") && !$(".ps-error"), "example " + i + " renders");
}
console.log("ok all examples render in the app");
await act(async () => root.unmount());
console.log("UI SMOKE PASSED");
process.exit(0);
