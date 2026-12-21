# phyloScope

**phyloScope 2.0** is a browser-only studio for publication-quality phylogeny figures. Load a tree
(Newick, NEXUS, BEAST/MrBayes annotated trees) and a trait table (CSV/TSV), build the figure from
layers, and export vector files that stay editable in Illustrator, Inkscape or Affinity. Nothing is
uploaded: trees and data stay in your browser.

**Live app (1.x):** https://keaghanjames.github.io/phylo-scope/ — the 1.x viewer is still available in 2.0 at `?classic`.

## What 2.0 does

- **Layouts:** rectangular, rounded, slanted, curved, circular, fan (opening angle, rotation, empty centre),
  unrooted equal-angle and daylight; root on any side (dendrograms); phylogram or cladogram.
- **Labels:** tip labels (italic, underscores as spaces, aligned with leader lines, coloured by data,
  text from a data column), node labels (support, BEAST annotations, node ages), clade bars with labels
  (auto-stacked when nested).
- **Symbols:** tip and node points mapped to data, support-value symbols by threshold class,
  dashed low-support branches.
- **Clades:** highlight boxes (plain, rounded, gradient; wedges in circular layouts), colour a clade's
  branches, collapse to triangles, rotate, reroot, midpoint root, keep only a clade, stretch a clade's spacing,
  links between taxa.
- **Silhouettes:** search [PhyloPic](https://www.phylopic.org/) by taxon (or upload your own SVG or PNG),
  attach an image to a tip or clade or drag it anywhere, and set its size, colours, outline, rotation and flip.
  Each image's creator and licence are kept, a credits line is written for you, and non-commercial
  licences are flagged. SVG uploads stay vector in exports; PNG uploads stay raster.
- **Data tracks aligned to tips:** heatmaps (several columns, separate scales), bar charts and dot/lollipop
  plots, stacked beside the tree or as rings around circular/fan trees.
- **Ancestral states, computed in the browser:** Mk (equal rates, ML rate) marginal probabilities as node
  pies or branch colours; ML Brownian-motion reconstruction as contMap-style colour gradients along branches
  (optionally on a log scale).
- **Time:** time axis (time before present or distance from root, user root age), grid lines or alternating
  bands, 95% HPD node-age bars from BEAST, a geological timescale (ICS 2023 epochs/periods/eras, CGMW colours)
  and geological shading behind the tree, scale bars.
- **Legends** for every mapped scale, plus support classes and highlighted clades.
- **Figures at journal size:** set the width in mm (85 / 120 / 180 presets) and fonts in points.
- **Exports:** SVG and PDF that keep live text in standard fonts (Helvetica / Times / Courier), named
  groups per layer, no rasterised parts; PNG at 300 or 600 dpi; the edited tree as Newick; the edited data as CSV.
- **R code:** Export → R code (ggtree) writes a self-contained script that redraws the figure with ggtree,
  ggtreeExtra, ggnewscale, deeptime, phytools and rphylopic, with the tree and data embedded. Ancestral states
  are recomputed in R (phytools `fastAnc` and `fitMk`/`ancr`), and match phyloScope's own values.
- **Projects:** undo/redo, autosave in the browser, and `.phyloscope.json` project files that store the tree,
  data and every layer.

See [docs/2.0-plan.md](docs/2.0-plan.md) for the design, the ggtree feature map and what is still to come.

## Local development

```bash
npm install
npm run dev          # http://localhost:5173/phylo-scope/
npm test             # parsers, tree edits, ancestral states (checked against brute force), export contract
npm run test:ui      # mounts the studio in jsdom and clicks through loading, editing and exporting
npm run examples     # renders the example presets to out-examples/*.svg and *.pdf
```

The example trees and traits in `public/examples/` are simulated (`npm run make-examples`), not real data.

## Built with

[React](https://react.dev/), [Vite](https://vite.dev/), [D3](https://d3js.org/) (scales and colour palettes)
and [jsPDF](https://github.com/parallax/jsPDF) (PDF writing).
