# Guide screenshots

Tools for the step screenshots on the site's guide pages (`site/*/index.html`, images in `site/assets/guides/`).

- `guide_capture.mjs <out dir> [app url] [patch,line,emissions,pair,farfield]` drives the workbench in Edge (or Chromium with `CHANNEL=chromium`) at 1440x1000, DPR 2, dark scheme. It saves one PNG per step, plus a JSON file holding the boxes of the controls the guide points at.
- `thumbs.py [--figure-2 <png>] [guide ...]` cuts each guide's card thumbnail (`site/assets/guides/thumbs/<guide>.webp`, 640x400) from that guide's own result picture. The openEMS comparison has no screenshot, so it needs `--figure-2`: a PNG of the landing page's Figure 2 (`#accuracy figure .plate`, 1440 px wide, DPR 2, light theme). The crop boxes are at the top of the script. A redrawn thumbnail keeps its file name, so returning readers can see the old one for up to four hours (docs/hosting.md).
- `annotate.py spec.json outdir` crops each shot (crop box in CSS px), draws the numbered callouts and arrows, and writes WebP. In the page, set the `<img>` width and height to half the file's pixel size.

Capture on a machine with a real GPU. In a GPU-less cloud container, WebGPU falls back to SwiftShader, and a 0.5 M-cell solve takes 12 to 45 minutes.

`specs/` holds the crop and callout specs for the current images. Their `src` paths point to `shots/`, so capture into a folder of that name, or edit the paths. The exception is `specs/lpda.json`, which reads the log-periodic guide's kept crops from `site/figures/data/lpda-shots/`; run it from the repository root.
- FEM guide: `fem_capture.cjs` records one in-tab solve of `examples/fem/wide-section-line.json` (stills for `specs/fem.json`, plus video frames); `fem_progress.py` stacks the progress-bar figure from its `stills/3-progress.png` and three of its frames.
- `fem_mesh_dump.ts` and `fem_mesh_render.py` draw the FEM guide's mesh pictures (Figure 1, the thumbnail and the three passes) from the tutorial board's own adaptive meshes, seen from above (top-plane triangles only). The renderer is written for this board: its outline and copper rectangles are constants in the script, and it uses Inter from `/usr/share/fonts/opentype/inter/` like `annotate.py`.
- `fem_svgs.py` writes the FEM guide's board drawing and S11 comparison chart, which the page holds inline.
