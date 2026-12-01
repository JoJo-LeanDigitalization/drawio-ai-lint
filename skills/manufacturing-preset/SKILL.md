---
name: drawio-manufacturing-preset
description: Industrial and manufacturing (MES/ERP/SOP) business flowchart preset for drawio-ai-lint. Enforces single-object traceability, explicit release/hold criteria, wait-and-recheck loops, and cross-system receipt verification on standard draw.io diagrams.
---

# Manufacturing & Business Process Flowchart Preset

Use this preset together with `drawio-ai-lint --preset manufacturing` when drawing operational or manufacturing process maps (Order-to-Cash, Engineering Change, Equipment Maintenance, Incoming Inspection, Procure-to-Pay).

## Core Business Rules

1. **Track one concrete object**: Follow a single material lot, work order, or document from trigger to final closure on one primary canvas. Keep quantities, states, and release credentials visible on the main flow.
2. **Distinguish Wait vs. Decision**: If a step must wait for a report, approval, or system receipt before branching, draw an explicit **Wait** node before the **Decision** diamond.
3. **Recheck after wait or rework**: When a wait resolves or rework finishes, route the return line back to the actual inspection/verification step—never skip straight to approval.
4. **Four-tip decision rule**: Every incoming and outgoing connector on a decision diamond must attach strictly to one of its four tips (top, right, bottom, left).
5. **Mark unknowns explicitly**: Do not invent shop-floor roles, forms, or approval thresholds. Attach an open callout note (`To Be Confirmed`) with a concrete question the stakeholder can answer directly.

## Verification Command

```bash
npx drawio-ai-lint layout process.drawio --preset manufacturing --include-titles --json
```

In addition to generic geometry checks, `--preset manufacturing` verifies:
- Electronic information-flow source endpoint gaps (tolerance: 3 canvas units)
- Custom system-window / end-marker endpoint gaps (review threshold: 2.5 canvas units)
- Unbridged crossings between information-flow connectors and regular flow edges
