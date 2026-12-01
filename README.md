# drawio-ai-lint

**Stop shipping AI-generated draw.io diagrams with crossing arrows, overlapping labels, and floating endpoints.**

`drawio-ai-lint` is a rendered-state geometric layout auditor and zero-dependency topology diff linter for `.drawio` diagrams. It runs standard draw.io (`mxGraph`) inside headless Chromium via Playwright, inspects the **actual rendered SVG paths and bounding boxes**, and returns deterministic CI exit codes (`0` / `1` / `2`) so your AI coding agent (Claude Code, Cursor, Antigravity, Codex, `next-ai-draw-io`) can self-audit and fix diagrams in a closed loop.

[中文文档 (README.zh-CN.md)](./README.zh-CN.md)

---

## Before & After (Real Audit Output)

| Before (`examples/broken-ai-output.drawio` — Exit `1`) | After (`examples/fixed-output.drawio` — Exit `0`) |
| :---: | :---: |
| ![Broken AI draw.io diagram](./examples/screenshots/broken-ai-output-p1-Incoming-QC-Broken.png) | ![Fixed draw.io diagram](./examples/screenshots/fixed-output-p1-Incoming-QC-Fixed.png) |

```text
$ drawio-ai-lint layout examples/broken-ai-output.drawio
[FAIL] broken-ai-output.drawio (preset: generic)
  Page 1 (Incoming-QC-Broken): 5 edges, 5 labels, 1 decision nodes
    ✗ selfLabelCrossings: 5
    ✗ decisionPortIssues: 1 (e_pass off-tip on "Pass QC?", distance: 34.83)

$ drawio-ai-lint layout examples/fixed-output.drawio
[PASS] fixed-output.drawio (preset: generic)
  Page 1 (Incoming-QC-Fixed): 6 edges, 6 labels, 1 decision nodes
    ✓ No layout collisions or endpoint errors detected
```

---

## Why This Exists

LLMs are great at generating valid draw.io XML—and terrible at spatial layout. Raw XML checks cannot see that:

- A connector cuts straight through another box (`edgeNodeCrossings`)
- A label collides with its own line, another line, or a nearby box (`edgeLabelCrossings`, `selfLabelCrossings`, `labelNodeOverlaps`)
- An arrowhead stops short of the target outline or floats unbound (`arrowEndpointGaps`)
- A decision diamond's incoming/outgoing line attaches to the slanted side instead of one of the four tips (`decisionPortIssues`)
- Re-saving in draw.io silently re-routed anchored connectors (`diff`)

`drawio-ai-lint` catches all of these automatically using true SVG fill contours (`isPointInFill`) and rendered text bounding boxes—no custom draw.io fork required.

---

## Quick Start

### 1. Topology Diff (Zero Dependencies)

Compare a draft `.drawio` / `<mxGraphModel>` against a revised or editor-saved `.drawio` (supports both compressed and uncompressed pages):

```bash
node bin/drawio-ai-lint.mjs diff examples/broken-ai-output.drawio examples/fixed-output.drawio
```

### 2. Rendered-State Layout Audit

Requires Node.js >= 20 and Playwright + Chromium:

```bash
npm install -D playwright
npx playwright install chromium

# Audit a broken diagram (exits with code 1)
node bin/drawio-ai-lint.mjs layout examples/broken-ai-output.drawio

# Audit a clean diagram (exits with code 0)
node bin/drawio-ai-lint.mjs layout examples/fixed-output.drawio

# Machine-readable JSON + per-page PNG screenshots
node bin/drawio-ai-lint.mjs layout examples/fixed-output.drawio --json --screenshot ./out
```

By default, `layout` loads `https://embed.diagrams.net/` via draw.io's official `postMessage` embed protocol. For air-gapped or local setups, pass your own draw.io server URL:

```bash
node bin/drawio-ai-lint.mjs layout diagram.drawio --url http://localhost:8080/
```

---

## What It Checks

| Category | Exit Code | Description |
| --- | :---: | --- |
| `edgeNodeCrossings` | `1` | Connector stroke enters the filled interior of a box (ignores clear corners of diamonds/rounded boxes) |
| `edgeLabelCrossings` | `1` | Another connector cuts through an edge label's rendered bounding box |
| `selfLabelCrossings` | `1` | Connector cuts through its own label |
| `labelNodeOverlaps` | `1` | Edge label overlaps the filled contour of a shape |
| `arrowEndpointGaps` | `1` | Rendered arrowhead tip gap exceeds tolerance (`7` canvas units; `3` for info-flow edges) |
| `decisionPortIssues` | `1` | Rhombus/decision edge is off-tip (`> 1` unit) or visually touching without binding (`unbound`) |
| `titleCrossings` / `titleTextOverflows` | `1` | Enabled with `--include-titles`; checks stage/branch/note titles and arrow-title glyph overflow |
| `collinearOverlaps` | `0` (review) | Non-shared parallel segments overlapping within `2` units for `>= 12` units |

### Exit Codes

- `0` — Passed (no automatic failures; review hints may still be listed)
- `1` — Layout or topology failure detected
- `2` — Incomplete check (unverified element, missing Playwright/Chromium, or malformed XML)

---

## Use with AI Coding Agents (Skills)

Drop the bundled agent skills into your coding agent to create a self-healing diagram loop:

- **Generic Agent Skill**: [`skills/drawio-audit/SKILL.md`](./skills/drawio-audit/SKILL.md) — teaches any AI agent to run `layout` + `diff`, interpret JSON failure coordinates, and fix diagrams until exit `0`.
- **Manufacturing / MES Business Preset**: [`skills/manufacturing-preset/SKILL.md`](./skills/manufacturing-preset/SKILL.md) — use with `--preset manufacturing` for industrial SOP / MES / ERP process maps (electronic info-flow source checks, system-window endpoint gaps, unbridged info-flow crossings).
- **Full Manufacturing Flowchart Kit (V1.9)**: Looking for the complete bilingual manufacturing & business flowchart methodology, custom industrial icon library, and 5 end-to-end `.drawio` examples? Check out our companion repo [manufacturing-flowchart-skill](https://github.com/JoJo-LeanDigitalization/manufacturing-flowchart-skill).

---

## Environment Variables

- `DRAWIO_EDITOR_URL`: Default draw.io URL if `--url` is not passed
- `DRAWIO_PLAYWRIGHT_MODULE`: Custom path to an existing `playwright` installation
- `DRAWIO_CHROMIUM`: Custom Chromium executable path

---

## License

MIT
