// Renders the example presets to SVG and PDF in ./out-examples, using the same code paths as the app.
// Usage: node scripts/render-examples.mjs [name-filter]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { parseTreeText } from "../src/core/io/nexus.js";
import { parseDelimited } from "../src/core/io/table.js";
import { assignIds, ladderize } from "../src/core/tree.js";
import { renderFigure } from "../src/core/render.js";
import { sceneToSVG } from "../src/core/svg.js";
import { sceneToPDF } from "../src/core/pdf.js";
import { EXAMPLES, presetSpec } from "../src/core/presets.js";

const filter = process.argv[2] || "";
mkdirSync("out-examples", { recursive: true });
const load = (f) => assignIds(ladderize(assignIds(parseTreeText(readFileSync("public/examples/" + f, "utf8"))[0].tree)));

for (const [i, ex] of EXAMPLES.entries()) {
  const name = String(i + 1).padStart(2, "0") + "-" + ex.id;
  if (filter && !name.includes(filter)) continue;
  const tree = load(ex.tree);
  const table = ex.data ? parseDelimited(readFileSync("public/examples/" + ex.data, "utf8")) : null;
  const spec = presetSpec(ex.id, tree, table);
  const t0 = performance.now();
  const fig = renderFigure({ tree, table, spec });
  const ms = Math.round(performance.now() - t0);
  writeFileSync(`out-examples/${name}.svg`, sceneToSVG(fig, { title: ex.name }));
  writeFileSync(`out-examples/${name}.pdf`, Buffer.from(sceneToPDF(fig).output("arraybuffer")));
  console.log(name, Math.round(fig.width), "x", Math.round(fig.height), "pt,", ms, "ms");
}
