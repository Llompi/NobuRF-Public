# Guide screenshots

Tools for the step screenshots on the site's guide pages (`site/*/index.html`, images in `site/assets/guides/`).

- `guide_capture.mjs <out dir> [app url] [patch,line,emissions,pair,farfield]` drives the workbench in Edge (or Chromium with `CHANNEL=chromium`) at 1440x1000, DPR 2, dark scheme. It saves one PNG per step, plus a JSON file holding the boxes of the controls the guide points at.
- `thumbs.py [--figure-2 <png>] [guide ...]` cuts each guide's card thumbnail (`site/assets/guides/thumbs/<guide>.webp`, 640x400) from that guide's own result picture. The openEMS comparison has no screenshot, so it needs `--figure-2`: a PNG of the landing page's Figure 2 (`#accuracy figure .plate`, 1440 px wide, DPR 2, light theme). The crop boxes are at the top of the script. A redrawn thumbnail keeps its file name, so returning readers can see the old one for up to four hours (docs/hosting.md).
- `annotate.py spec.json outdir` crops each shot (crop box in CSS px), draws the numbered callouts and arrows, and writes WebP. In the page, set the `<img>` width and height to half the file's pixel size.

Capture on a machine with a real GPU. In a GPU-less cloud container, WebGPU falls back to SwiftShader, and a 0.5 M-cell solve takes 12 to 45 minutes.

`specs/` holds the crop and callout specs for the current images. Their `src` paths point to `shots/`, so capture into a folder of that name, or edit the paths.
