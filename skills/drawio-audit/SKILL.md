---
name: drawio-audit
description: Audit and self-fix AI-generated draw.io (.drawio) diagrams using rendered-state geometry checks and topology diffs. Use after creating or editing any draw.io flowchart, architecture diagram, or process map to eliminate crossing edges, overlapping labels, dangling arrowheads, and off-tip decision ports before delivery.
---

# draw.io AI Layout & Topology Audit

Never declare a `.drawio` diagram done based on raw XML alone. Always run `drawio-ai-lint` against the rendered diagram and fix every reported failure until the exit code is `0`.

## Workflow

1. **Snapshot the draft** before making edits (or opening in an editor) so you can verify no edges were silently dropped or re-routed.
2. **Run rendered-state layout audit**:
   ```bash
   npx drawio-ai-lint layout diagram.drawio --json
   ```
   - Exit `0`: No automatic layout collisions or endpoint errors. Check `reviews.collinearOverlaps` for visual clarity.
   - Exit `1`: Fix every item in `pages[].failures`, then re-run.
   - Exit `2`: Incomplete check (missing browser, timeout, or unverified element). Inspect stderr and retry.
3. **Fix by failure category**:
   - `edgeNodeCrossings`: Add explicit orthogonal `<Array as="points">` waypoints or reposition the obstacle box so the connector routes around it.
   - `edgeLabelCrossings` / `selfLabelCrossings` / `labelNodeOverlaps`: Adjust label `<mxGeometry x="..." y="..." relative="1">` or `<mxPoint as="offset">` to move the label into clear whitespace.
   - `arrowEndpointGaps`: Bind `target="<cellId>"` properly or remove stray `targetPerimeterSpacing` / floating `targetPoint`.
   - `decisionPortIssues`: On rhombus/decision nodes, bind every incoming and outgoing edge strictly to one of the four tips (`exitX=0.5;exitY=0`, `exitX=1;exitY=0.5`, `exitX=0.5;exitY=1`, or `exitX=0;exitY=0.5`, and matching `entryX`/`entryY`).
4. **Run topology diff after revisions**:
   ```bash
   npx drawio-ai-lint diff draft.drawio revised.drawio
   ```
   Verify that only intended edges changed and no previously anchored connectors lost their endpoints or labels.
