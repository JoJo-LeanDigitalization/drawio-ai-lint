/**
 * Browser-side rendered-state geometry inspector for standard draw.io (mxGraph).
 *
 * Executed inside Playwright's frame.evaluate() against a live draw.io EditorUi instance.
 * Supports two presets:
 *   - "generic" (default): works on any standard draw.io flowchart/diagram.
 *   - "manufacturing": adds industrial/MES checks (info-flow edges, system windows,
 *     fixed region boundaries, nearby parallel lines).
 */

export function inspectRenderedPage(options = {}) {
  const { includeTitles = false, preset = 'generic' } = options;
  const enableManufacturing = preset === 'manufacturing';

  const ui = window.__drawioAiLintUi;
  if (!ui?.editor?.graph) {
    throw new Error('draw.io EditorUi instance not captured');
  }
  const graph = ui.editor.graph;
  const view = graph.view;
  graph.zoomTo(1);
  view.validate();

  function rectangle(box) {
    return { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height };
  }

  function overlap(a, b) {
    return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
  }

  function intersectsInterior(from, to, box) {
    let start = 0;
    let end = 1;
    // Ignores contact at the outer rounding pixel of a label.
    for (const [a, b, lower, upper] of [
      [from.x, to.x, box.left + 0.5, box.right - 0.5],
      [from.y, to.y, box.top + 0.5, box.bottom - 0.5],
    ]) {
      if (a === b) {
        if (a <= lower || a >= upper) return false;
        continue;
      }
      const atLower = (lower - a) / (b - a);
      const atUpper = (upper - a) / (b - a);
      start = Math.max(start, Math.min(atLower, atUpper));
      end = Math.min(end, Math.max(atLower, atUpper));
    }
    return start < end;
  }

  function textOf(cell) {
    const element = document.createElement('div');
    element.innerHTML = graph.convertValueToString(cell);
    return (element.textContent || '').trim();
  }

  const svgRoot = view.getDrawPane().ownerSVGElement || view.getDrawPane();
  const graphToScreen = svgRoot.getScreenCTM();
  const screenToGraph = graphToScreen.inverse();

  const labels = [];
  const titles = [];
  const strokes = [];
  const boxes = [];
  let edgeCount = 0;
  let withoutVisiblePaths = 0;

  const arrowEndpointHits = [];
  const arrowEndpointUnverified = [];
  let arrowEndpointsChecked = 0;

  const decisionPortHits = [];
  const decisionPortUnverified = [];
  let decisionPortsChecked = 0;

  // Manufacturing preset metrics
  const sourceEndpointHits = [];
  const sourceEndpointUnverified = [];
  let sourceEndpointsChecked = 0;
  const systemEndpointReviews = [];
  let systemEndpointsMeasured = 0;

  const contourCache = new Map();

  function paintedPaths(shape, selector) {
    return [...(shape?.node?.querySelectorAll(selector) || [])].filter(node => {
      const css = getComputedStyle(node);
      return (
        css.visibility === 'visible' &&
        css.display !== 'none' &&
        Number(css.opacity) > 0 &&
        ((css.stroke !== 'none' && Number(css.strokeOpacity) > 0) ||
          (css.fill !== 'none' && Number(css.fillOpacity) > 0)) &&
        typeof node.getTotalLength === 'function' &&
        node.getTotalLength() > 0
      );
    });
  }

  function asCanvas(node) {
    return screenToGraph.multiply(node.getScreenCTM());
  }

  function samplePath(node, transform, visit) {
    const length = node.getTotalLength();
    const samples = Math.max(1, Math.ceil(length / 2));
    const step = length / samples;
    let prior = node.getPointAtLength(0);
    for (let i = 1; i <= samples; i++) {
      const next = node.getPointAtLength(Math.min(length, i * step));
      // A move between separate SVG subpaths is not a drawn segment.
      if (Math.hypot(prior.x - next.x, prior.y - next.y) <= step + 0.6) {
        visit(prior.matrixTransform(transform), next.matrixTransform(transform));
      }
      prior = next;
    }
  }

  function contourOf(target) {
    if (!contourCache.has(target.id)) {
      const paths = paintedPaths(view.getState(target)?.shape, 'path,polygon,polyline,line,rect,ellipse,circle');
      const segments = [];
      for (const outline of paths) {
        samplePath(outline, asCanvas(outline), (from, to) => segments.push([from, to]));
      }
      const fills = paths
        .filter(
          node =>
            typeof node.isPointInFill === 'function' &&
            getComputedStyle(node).fill !== 'none' &&
            Number(getComputedStyle(node).fillOpacity) > 0
        )
        .map(node => ({ node, toLocal: asCanvas(node).inverse() }));
      contourCache.set(target.id, { segments, fills });
    }
    return contourCache.get(target.id);
  }

  function pointToSegment(point, [from, to]) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const sq = dx * dx + dy * dy;
    const t = sq ? Math.min(1, Math.max(0, ((point.x - from.x) * dx + (point.y - from.y) * dy) / sq)) : 0;
    return Math.hypot(point.x - from.x - t * dx, point.y - from.y - t * dy);
  }

  function visibleGap(points, contour) {
    if (
      points.some(point =>
        contour.fills.some(({ node, toLocal }) => node.isPointInFill(point.matrixTransform(toLocal)))
      )
    ) {
      return 0;
    }
    let gap = Infinity;
    for (const point of points) {
      for (const segment of contour.segments) {
        gap = Math.min(gap, pointToSegment(point, segment));
      }
    }
    return gap;
  }

  function inspectElectronicSource(edge, state, shown) {
    if (!enableManufacturing) return;
    const { source } = edge;
    const { style } = state;
    if (
      style.shape !== 'mxgraph.lean_mapping.electronic_info_flow_edge' ||
      !source?.vertex ||
      Number(style.sourcePerimeterSpacing || 0) > 0
    ) {
      return;
    }
    const contour = contourOf(source);
    const shaft = shown[0];
    if (!shaft || !contour.segments.length) {
      sourceEndpointUnverified.push({ edge: edge.id, source: source.id, direction: 'source' });
      return;
    }
    sourceEndpointsChecked++;
    const start = shaft.getPointAtLength(0).matrixTransform(asCanvas(shaft));
    const gap = visibleGap([start], contour);
    const tolerance = 3;
    if (gap > tolerance) {
      const frameText = [source, ...(source.children || [])].map(textOf).filter(Boolean).join(' / ');
      sourceEndpointHits.push({
        edge: edge.id,
        source: source.id,
        direction: 'source',
        text: frameText.slice(0, 160),
        gap: Number(gap.toFixed(1)),
        tolerance,
      });
    }
  }

  function inspectOrdinarySystemEnd(edge, terminal, points, direction) {
    if (!enableManufacturing) return;
    const state = view.getState(terminal);
    const style = state?.style;
    if (!terminal?.vertex || !style?.shape?.startsWith('stencil(')) return;
    const isSystem =
      (Number(style.container) === 1 && (terminal.children?.length || 0) > 0) ||
      ((graph.model.isLayer(terminal.parent) || view.getState(terminal.parent)?.style?.shape === 'swimlane') &&
        state.width >= 100 &&
        state.height >= 50);
    const isEnd = direction === 'target' && /^(?:结束|End)$/iu.test(textOf(terminal));
    if (!isSystem && !isEnd) return;
    const contour = contourOf(terminal);
    if (!contour.segments.length) return;
    systemEndpointsMeasured++;
    const gap = visibleGap(points, contour);
    if (gap <= 2.5) return;
    const frame = (terminal.children || []).map(textOf).filter(Boolean)[0] || textOf(terminal);
    systemEndpointReviews.push({
      edge: edge.id,
      terminal: terminal.id,
      frame: frame.slice(0, 160),
      kind: isEnd ? 'end' : 'system-window',
      direction,
      gap: Number(gap.toFixed(1)),
    });
  }

  function inspectArrow(edge, state, shown) {
    const style = state.style;
    const intrinsicArrow = /(?:manual|electronic)_info_flow_edge$/.test(style.shape || '');
    const marker = style.endArrow && style.endArrow !== 'none' && style.endArrow !== '0';

    if (
      !intrinsicArrow &&
      marker &&
      !Number(style.sourcePerimeterSpacing || 0) &&
      (!style.startArrow || style.startArrow === 'none' || style.startArrow === '0') &&
      shown.length
    ) {
      const shaft = shown[0];
      const point = shaft.getPointAtLength(0).matrixTransform(asCanvas(shaft));
      inspectOrdinarySystemEnd(edge, edge.source, [point], 'source');
    }

    if (!edge.target?.vertex || (!marker && !intrinsicArrow) || Number(style.targetPerimeterSpacing || 0) > 0) {
      return;
    }
    const contour = contourOf(edge.target);
    if (!shown.length || !contour.segments.length) {
      arrowEndpointUnverified.push({ edge: edge.id, target: edge.target.id });
      return;
    }
    arrowEndpointsChecked++;
    const shaft = shown[0];
    const end = shaft.getPointAtLength(shaft.getTotalLength()).matrixTransform(asCanvas(shaft));
    const terminalPaint = [end];
    const radius = Math.max(16, 2 * (Number(style.endSize) || 6) + 2 * (Number(style.strokeWidth) || 1));
    for (const part of shown.slice(1)) {
      samplePath(part, asCanvas(part), (from, to) => {
        for (const point of [from, to]) {
          if (Math.hypot(point.x - end.x, point.y - end.y) <= radius) terminalPaint.push(point);
        }
      });
    }
    if (!intrinsicArrow) inspectOrdinarySystemEnd(edge, edge.target, terminalPaint, 'target');
    const gap = visibleGap(terminalPaint, contour);
    const tolerance = intrinsicArrow ? 3 : 7;
    if (gap > tolerance) {
      arrowEndpointHits.push({
        edge: edge.id,
        target: edge.target.id,
        text: textOf(edge.target).slice(0, 160),
        gap: Number(gap.toFixed(1)),
        tolerance,
      });
    }
  }

  const cells = Object.values(graph.model.cells);
  const decisionStyles = new Set(['mxgraph.flowchart.decision', 'rhombus']);
  const decisionOutlines = new Map();
  const portTolerance = 1;

  for (const cell of cells) {
    const state = view.getState(cell);
    if (!cell.vertex || !decisionStyles.has(state?.style.shape)) continue;
    const outline = paintedPaths(state.shape, 'path,polygon')[0];
    if (!outline) {
      decisionOutlines.set(cell.id, { cell, tips: [] });
      continue;
    }
    const { x, y, width, height } = outline.getBBox();
    const toCanvas = asCanvas(outline);
    const tips = [
      ['top', x + width / 2, y],
      ['right', x + width, y + height / 2],
      ['bottom', x + width / 2, y + height],
      ['left', x, y + height / 2],
    ].map(([name, u, v]) => ({ name, point: new DOMPoint(u, v).matrixTransform(toCanvas) }));
    decisionOutlines.set(cell.id, { cell, tips });
  }

  function inspectDecisionPorts(edge, state, shown) {
    const { style, absolutePoints } = state;
    const intrinsic = /(?:manual|electronic)_info_flow_edge$/.test(style.shape || '');
    const hasMarker = value => value && value !== 'none' && value !== '0';
    if (!intrinsic && Number(style.dashed) === 1 && !hasMarker(style.startArrow) && !hasMarker(style.endArrow)) {
      return;
    }
    const ends = [
      { terminal: edge.source, point: absolutePoints?.[0], direction: 'outgoing' },
      { terminal: edge.target, point: absolutePoints?.at(-1), direction: 'incoming' },
    ];
    if (intrinsic && shown.length) {
      const shaft = shown[0];
      const toCanvas = asCanvas(shaft);
      ends[0].point = shaft.getPointAtLength(0).matrixTransform(toCanvas);
      ends[1].point = shaft.getPointAtLength(shaft.getTotalLength()).matrixTransform(toCanvas);
    }
    for (const { terminal, point, direction } of ends) {
      const bound = decisionOutlines.get(terminal?.id);
      if (bound && (!point || !bound.tips.length || !shown.length)) {
        decisionPortUnverified.push({ edge: edge.id, node: bound.cell.id, direction });
        continue;
      }
      if (!point) continue;

      const expected = bound
        ? [bound]
        : terminal
          ? []
          : [...decisionOutlines.values()].filter(({ tips }) =>
              tips.some(
                ({ point: start }, idx) =>
                  pointToSegment(point, [start, tips[(idx + 1) % tips.length].point]) <= portTolerance
              )
            );
      for (const { cell, tips } of expected) {
        let nearest = null;
        for (const tip of tips) {
          const distance = Math.hypot(point.x - tip.point.x, point.y - tip.point.y);
          if (!nearest || distance < nearest.distance) nearest = { name: tip.name, distance };
        }
        decisionPortsChecked++;
        if (bound && nearest.distance <= portTolerance) continue;
        const label = [edge, ...(edge.children || [])].map(textOf).filter(Boolean).join(' / ');
        decisionPortHits.push({
          edge: edge.id,
          node: cell.id,
          text: textOf(cell),
          direction,
          label,
          reason: bound ? 'off-tip' : 'unbound',
          nearestTip: nearest.name,
          distance: Number(nearest.distance.toFixed(2)),
        });
      }
    }
  }

  for (const edge of cells) {
    const state = view.getState(edge);
    if (!edge.edge || !state || !state.shape?.node) continue;
    edgeCount += 1;
    for (const label of [edge, ...(edge.children || [])]) {
      const rendered = view.getState(label)?.text?.boundingBox;
      const value = graph.convertValueToString(label).trim();
      if (rendered && value && rendered.width > 1 && rendered.height > 1) {
        labels.push({ id: label.id, owner: edge.id, value, box: rectangle(rendered) });
      }
    }
    const shown = paintedPaths(state.shape, 'path,polyline,line,polygon');
    if (!shown.length) withoutVisiblePaths += 1;
    inspectElectronicSource(edge, state, shown);
    inspectArrow(edge, state, shown);
    inspectDecisionPorts(edge, state, shown);
    for (const [index, node] of shown.entries()) {
      const transform = screenToGraph.multiply(node.getScreenCTM());
      const area = node.getBBox();
      const corners = [
        [area.x, area.y],
        [area.x + area.width, area.y],
        [area.x, area.y + area.height],
        [area.x + area.width, area.y + area.height],
      ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(transform));
      const box = {
        left: Math.min(...corners.map(p => p.x)),
        top: Math.min(...corners.map(p => p.y)),
        right: Math.max(...corners.map(p => p.x)),
        bottom: Math.max(...corners.map(p => p.y)),
      };
      strokes.push({ owner: edge.id, node, box, transform, shaft: index === 0 });
    }
  }

  function nodeFill(state) {
    const candidates = state.shape?.node?.querySelectorAll('path,polygon,rect,ellipse,circle') || [];
    return [...candidates]
      .filter(node => {
        const css = getComputedStyle(node);
        return (
          css.visibility === 'visible' &&
          css.display !== 'none' &&
          Number(css.opacity) > 0 &&
          css.fill !== 'none' &&
          Number(css.fillOpacity) > 0 &&
          typeof node.isPointInFill === 'function'
        );
      })
      .map(node => ({
        node,
        toLocal: node.getScreenCTM().inverse().multiply(graphToScreen),
      }));
  }

  for (const cell of cells) {
    if (!cell.vertex || cell.parent?.edge || cell.isConnectable?.() === false) continue;
    const state = view.getState(cell);
    if (!state || state.width < 16 || state.height < 16) continue;
    const style = state.style;
    const namedStyle = (cell.style || '').split(';');
    const parent = cell.parent && view.getState(cell.parent);
    const inBusinessLayer = graph.model.isLayer(cell.parent) || parent?.style?.shape === 'swimlane';
    const nestedAction =
      !inBusinessLayer &&
      style.shape === 'rectangle' &&
      style.rounded &&
      (style.container == 1 || (cell.children || []).length > 0);
    if (!inBusinessLayer && !nestedAction) continue;
    if (
      namedStyle.includes('text') ||
      ['swimlane', 'group'].includes(style.shape) ||
      style.strokeColor === 'none' ||
      namedStyle.includes('strokeColor=none') ||
      ['stage', 'branch', 'note'].includes(style.flowchartTitle) ||
      (['singleArrow', 'mxgraph.arrows2.arrow'].includes(style.shape) && /^\d{2}\s+\S/u.test(textOf(cell)))
    ) {
      continue;
    }
    const fills = nodeFill(state);
    if (!fills.length) continue;
    const geometry = rectangle(state);
    const inset = 2;
    const box = {
      left: geometry.left + inset,
      right: geometry.right - inset,
      top: geometry.top + inset,
      bottom: geometry.bottom - inset,
    };
    boxes.push({ id: cell.id, text: textOf(cell).slice(0, 160), box, fills });
  }

  if (includeTitles) {
    for (const cell of cells) {
      const state = view.getState(cell);
      const rendered = state?.text?.boundingBox;
      if (!cell.vertex || !rendered || rendered.width <= 1 || rendered.height <= 1) continue;
      const style = state.style;
      const explicit = style.flowchartTitle;
      const value = textOf(cell);
      const plainText = (cell.style || '').split(';').includes('text');
      const bold =
        (Number(style.fontStyle) & 1) || /<(?:b|strong)\b/iu.test(graph.convertValueToString(cell));
      if (!value) continue;
      let kind = ['stage', 'branch', 'note'].includes(explicit) ? explicit : null;
      if (!kind) {
        if (['singleArrow', 'mxgraph.arrows2.arrow'].includes(style.shape) && /^\d{2}\s+\S/u.test(value)) {
          kind = 'stage';
        } else if (
          style.align === 'left' &&
          (plainText || !style.strokeColor || style.strokeColor === 'none') &&
          bold &&
          /[（(][^）)]+[）)]$/u.test(value)
        ) {
          kind = 'branch';
        } else if (plainText && graph.model.isLayer(cell.parent)) {
          kind = 'note';
        }
      }
      if (!kind) continue;

      const shapeNode = state.shape?.node;
      const candidateFills = kind === 'note' ? [] : shapeNode?.querySelectorAll('path,polygon,rect') || [];
      const painted = [...candidateFills].filter(node => {
        const css = getComputedStyle(node);
        return (
          css.fill !== 'none' &&
          Number(css.fillOpacity) > 0 &&
          css.visibility === 'visible' &&
          typeof node.isPointInFill === 'function'
        );
      });
      const labelBox = rectangle(rendered);
      const shapeBox = painted.length ? rectangle(state) : labelBox;
      const graphToShape = painted.map(node => node.getScreenCTM().inverse().multiply(graphToScreen));
      titles.push({ id: cell.id, kind, value, box: shapeBox, labelBox, painted, graphToShape, state });
    }
  }

  function crossesTitle(from, to, title) {
    if (intersectsInterior(from, to, title.labelBox)) return true;
    if (!title.painted.length || !intersectsInterior(from, to, title.box)) return false;
    const mid = new DOMPoint((from.x + to.x) / 2, (from.y + to.y) / 2);
    return title.painted.some((shape, idx) =>
      shape.isPointInFill(mid.matrixTransform(title.graphToShape[idx]))
    );
  }

  function crossesBox(from, to, item) {
    if (!intersectsInterior(from, to, item.box)) return false;
    const x = (from.x + to.x) / 2;
    const y = (from.y + to.y) / 2;
    return item.fills.some(({ node, toLocal }) =>
      [
        [0, 0],
        [-2, 0],
        [2, 0],
        [0, -2],
        [0, 2],
      ].every(([dx, dy]) => node.isPointInFill(new DOMPoint(x + dx, y + dy).matrixTransform(toLocal)))
    );
  }

  const edgeLabelCrossings = new Map();
  const selfLabelCrossings = new Map();
  const edgeNodeCrossings = new Map();
  const titleCrossings = new Map();

  for (const { owner, node, box, transform } of strokes) {
    const nearby = labels.filter(label => overlap(box, label.box));
    const nearbyBoxes = boxes.filter(item => overlap(box, item.box));
    const adjacentTitles = titles.filter(title => overlap(box, title.box) || overlap(box, title.labelBox));
    if (!nearby.length && !nearbyBoxes.length && !adjacentTitles.length) continue;

    samplePath(node, transform, (from, to) => {
      for (const label of nearby) {
        const bucket = label.owner === owner ? selfLabelCrossings : edgeLabelCrossings;
        const key = JSON.stringify([owner, label.id]);
        if (!bucket.has(key) && intersectsInterior(from, to, label.box)) {
          bucket.set(key, {
            crossingEdge: owner,
            label: label.id,
            labelOnEdge: label.owner,
            text: label.value,
          });
        }
      }
      for (const item of nearbyBoxes) {
        const key = JSON.stringify([owner, item.id]);
        if (!edgeNodeCrossings.has(key) && crossesBox(from, to, item)) {
          const edge = graph.model.getCell(owner);
          const relation =
            edge.source?.id === item.id ? 'source' : edge.target?.id === item.id ? 'target' : 'other';
          edgeNodeCrossings.set(key, {
            crossingEdge: owner,
            node: item.id,
            relation,
            text: item.text,
          });
        }
      }
      for (const title of adjacentTitles) {
        if (crossesTitle(from, to, title)) {
          titleCrossings.set(JSON.stringify([owner, title.id]), {
            crossingEdge: owner,
            title: title.id,
            kind: title.kind,
            text: title.value,
          });
        }
      }
    });
  }

  const labelNodeOverlaps = [];
  for (const label of labels) {
    for (const item of boxes) {
      const left = Math.max(label.box.left, item.box.left);
      const right = Math.min(label.box.right, item.box.right);
      const top = Math.max(label.box.top, item.box.top);
      const bottom = Math.min(label.box.bottom, item.box.bottom);
      if (right - left <= 1 || bottom - top <= 1) continue;
      const columns = Math.ceil((right - left) / 3);
      const rows = Math.ceil((bottom - top) / 3);
      let intersectsFill = false;
      for (let r = 0; r < rows && !intersectsFill; r++) {
        const y = top + ((bottom - top) * (r + 0.5)) / rows;
        for (let c = 0; c < columns && !intersectsFill; c++) {
          const x = left + ((right - left) * (c + 0.5)) / columns;
          intersectsFill = item.fills.some(({ node, toLocal }) =>
            [
              [-0.5, 0],
              [0.5, 0],
              [0, -0.5],
              [0, 0.5],
            ].every(([dx, dy]) => node.isPointInFill(new DOMPoint(x + dx, y + dy).matrixTransform(toLocal)))
          );
        }
      }
      if (intersectsFill) {
        labelNodeOverlaps.push({
          label: label.id,
          labelOnEdge: label.owner,
          labelText: label.value,
          node: item.id,
          text: item.text,
        });
      }
    }
  }

  // Title text overflow check (right-pointing stage arrow titles)
  function renderedCharacterBoxes(textNode) {
    const html =
      textNode?.localName === 'foreignObject' ? textNode : textNode?.querySelector('foreignObject');
    const characters = [];
    if (html) {
      const walker = document.createTreeWalker(html, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        let offset = 0;
        for (const character of node.data) {
          const end = offset + character.length;
          if (character.trim()) {
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, end);
            for (const rect of range.getClientRects()) {
              if (rect.width > 1 && rect.height > 1) {
                characters.push({ character, rect, toCanvas: screenToGraph });
              }
            }
          }
          offset = end;
        }
      }
      return characters;
    }
    for (const text of textNode?.querySelectorAll('text') || []) {
      const value = text.textContent;
      const length = text.getNumberOfChars();
      if (value.length !== length) continue;
      const toCanvas = asCanvas(text);
      for (let i = 0; i < length; i++) {
        if (!value[i].trim()) continue;
        const rect = text.getExtentOfChar(i);
        if (rect.width > 1 && rect.height > 1) {
          characters.push({ character: value[i], rect, toCanvas });
        }
      }
    }
    return characters;
  }

  const titleTextOverflowHits = [];
  const titleTextOverflowUnverified = [];
  let arrowTitleTextChecked = 0;
  for (const title of titles) {
    const { style } = title.state;
    if (
      title.kind !== 'stage' ||
      !['singleArrow', 'mxgraph.arrows2.arrow'].includes(style.shape) ||
      (style.direction || 'east') !== 'east' ||
      Number(style.rotation || 0) !== 0 ||
      Number(style.flipH || 0) ||
      Number(style.flipV || 0)
    ) {
      continue;
    }
    const chars = renderedCharacterBoxes(title.state.text?.node);
    if (!title.painted.length || !chars.length) {
      titleTextOverflowUnverified.push({ title: title.id, text: title.value });
      continue;
    }
    arrowTitleTextChecked++;
    const outside = chars.filter(({ rect, toCanvas }) => {
      const xs = [0.2, 0.5, 0.85];
      const ys = [0.27, 0.5, 0.73];
      return xs.some(x =>
        ys.some(y => {
          const point = new DOMPoint(rect.x + rect.width * x, rect.y + rect.height * y).matrixTransform(
            toCanvas
          );
          return !title.painted.some((fill, idx) =>
            fill.isPointInFill(point.matrixTransform(title.graphToShape[idx]))
          );
        })
      );
    });
    if (outside.length) {
      titleTextOverflowHits.push({
        title: title.id,
        text: title.value,
        outsideCharacters: outside.map(({ character }) => character).join(''),
      });
    }
  }

  // Collinear edge overlap review (generic)
  const shafts = strokes.filter(stroke => stroke.shaft);
  const axisRuns = [];
  function isArrowlessDashed(edge) {
    const style = view.getState(edge)?.style || {};
    const intrinsic = /(?:manual|electronic)_info_flow_edge$/.test(style.shape || '');
    const hasMarker = v => v && v !== 'none' && v !== '0';
    return !intrinsic && Number(style.dashed) === 1 && !hasMarker(style.startArrow) && !hasMarker(style.endArrow);
  }
  function pushMergedRun(list, axis, coord, low, high) {
    const prior = list.at(-1);
    if (
      prior &&
      prior.axis === axis &&
      Math.abs(prior.coord - coord) <= 0.35 &&
      low <= prior.max + 0.6 &&
      high >= prior.min - 0.6
    ) {
      prior.min = Math.min(prior.min, low);
      prior.max = Math.max(prior.max, high);
    } else {
      list.push({ axis, coord, min: low, max: high });
    }
  }
  for (const shaft of shafts) {
    const edgeCell = graph.model.getCell(shaft.owner);
    if (!edgeCell || isArrowlessDashed(edgeCell)) continue;
    const merged = [];
    samplePath(shaft.node, shaft.transform, (from, to) => {
      if (Math.abs(from.y - to.y) <= 0.25 && Math.abs(from.x - to.x) > 0.25) {
        pushMergedRun(merged, 'horizontal', (from.y + to.y) / 2, Math.min(from.x, to.x), Math.max(from.x, to.x));
      } else if (Math.abs(from.x - to.x) <= 0.25 && Math.abs(from.y - to.y) > 0.25) {
        pushMergedRun(merged, 'vertical', (from.x + to.x) / 2, Math.min(from.y, to.y), Math.max(from.y, to.y));
      }
    });
    for (const run of merged) {
      if (run.max - run.min >= 12) {
        axisRuns.push({
          owner: shaft.owner,
          sourceId: edgeCell.source?.id || null,
          targetId: edgeCell.target?.id || null,
          ...run,
        });
      }
    }
  }
  function touchesTerminalBox(run, cellId, ovMin, ovMax) {
    if (!cellId) return false;
    const st = view.getState(graph.model.getCell(cellId));
    if (!st) return false;
    const pad = 6;
    if (run.axis === 'horizontal') {
      return (
        run.coord >= st.y - pad &&
        run.coord <= st.y + st.height + pad &&
        ovMin <= st.x + st.width + pad &&
        ovMax >= st.x - pad
      );
    }
    return (
      run.coord >= st.x - pad &&
      run.coord <= st.x + st.width + pad &&
      ovMin <= st.y + st.height + pad &&
      ovMax >= st.y - pad
    );
  }
  const collinearMap = new Map();
  for (let i = 0; i < axisRuns.length; i++) {
    const a = axisRuns[i];
    for (let j = i + 1; j < axisRuns.length; j++) {
      const b = axisRuns[j];
      if (a.owner === b.owner || a.axis !== b.axis) continue;
      const perp = Math.abs(a.coord - b.coord);
      if (perp > 2) continue;
      const ovMin = Math.max(a.min, b.min);
      const ovMax = Math.min(a.max, b.max);
      const overlapLength = ovMax - ovMin;
      if (overlapLength < 12) continue;
      if (a.sourceId && a.sourceId === b.sourceId && touchesTerminalBox(a, a.sourceId, ovMin, ovMax)) continue;
      if (a.targetId && a.targetId === b.targetId && touchesTerminalBox(a, a.targetId, ovMin, ovMax)) continue;
      const [edgeA, edgeB] = a.owner < b.owner ? [a.owner, b.owner] : [b.owner, a.owner];
      const key = `${edgeA}|${edgeB}|${a.axis}`;
      const existing = collinearMap.get(key);
      if (!existing || overlapLength > existing.overlapLength) {
        collinearMap.set(key, {
          edgeA,
          edgeB,
          axis: a.axis,
          overlapLength: Number(overlapLength.toFixed(1)),
          gap: Number(perp.toFixed(1)),
        });
      }
    }
  }
  const collinearOverlapReviews = [...collinearMap.values()];

  const labelTitleOverlaps = [];
  for (const label of labels) {
    for (const title of titles) {
      const width = Math.min(label.box.right, title.labelBox.right) - Math.max(label.box.left, title.labelBox.left);
      const height = Math.min(label.box.bottom, title.labelBox.bottom) - Math.max(label.box.top, title.labelBox.top);
      if (width <= 1 || height <= 1) continue;
      labelTitleOverlaps.push({
        label: label.id,
        labelOnEdge: label.owner,
        labelText: label.value,
        title: title.id,
        kind: title.kind,
        text: title.value,
      });
    }
  }

  // Optional manufacturing preset: info-flow crossings
  const infoFlowCrossingReviews = [];
  if (enableManufacturing) {
    function segmentsProperlyCross(p1, p2, p3, p4) {
      const orient = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      const o1 = orient(p1, p2, p3);
      const o2 = orient(p1, p2, p4);
      const o3 = orient(p3, p4, p1);
      const o4 = orient(p3, p4, p2);
      if (o1 * o2 >= 0 || o3 * o4 >= 0) return null;
      const denom = (p1.x - p2.x) * (p3.y - p4.y) - (p1.y - p2.y) * (p3.x - p4.x);
      if (Math.abs(denom) < 1e-6) return null;
      const t = ((p1.x - p3.x) * (p3.y - p4.y) - (p1.y - p3.y) * (p3.x - p4.x)) / denom;
      return { x: p1.x + t * (p2.x - p1.x), y: p1.y + t * (p2.y - p1.y) };
    }
    const edgePolylines = [];
    for (const shaft of shafts) {
      const edgeCell = graph.model.getCell(shaft.owner);
      if (!edgeCell || isArrowlessDashed(edgeCell)) continue;
      const shapeName = view.getState(edgeCell)?.style?.shape || '';
      const isInfoFlow = /(?:manual|electronic)_info_flow_edge$/.test(shapeName);
      const segs = [];
      samplePath(shaft.node, shaft.transform, (from, to) => segs.push([from, to]));
      if (!segs.length) continue;
      edgePolylines.push({
        owner: shaft.owner,
        isInfoFlow,
        box: shaft.box,
        start: segs[0][0],
        end: segs.at(-1)[1],
        segs,
      });
    }
    const crossingMap = new Map();
    for (let i = 0; i < edgePolylines.length; i++) {
      const a = edgePolylines[i];
      for (let j = i + 1; j < edgePolylines.length; j++) {
        const b = edgePolylines[j];
        if (!a.isInfoFlow && !b.isInfoFlow) continue;
        if (!overlap(a.box, b.box)) continue;
        let hit = null;
        for (const [p1, p2] of a.segs) {
          for (const [p3, p4] of b.segs) {
            const pt = segmentsProperlyCross(p1, p2, p3, p4);
            if (!pt) continue;
            const nearEnd = [a.start, a.end, b.start, b.end].some(e => Math.hypot(pt.x - e.x, pt.y - e.y) <= 8);
            if (!nearEnd) {
              hit = pt;
              break;
            }
          }
          if (hit) break;
        }
        if (hit) {
          const [edgeA, edgeB] = a.owner < b.owner ? [a.owner, b.owner] : [b.owner, a.owner];
          const key = `${edgeA}|${edgeB}`;
          if (!crossingMap.has(key)) {
            crossingMap.set(key, {
              edgeA,
              edgeB,
              x: Number(hit.x.toFixed(1)),
              y: Number(hit.y.toFixed(1)),
            });
          }
        }
      }
    }
    infoFlowCrossingReviews.push(...crossingMap.values());
  }

  const result = {
    stats: {
      edges: edgeCount,
      labels: labels.length,
      withoutVisiblePaths,
      arrowEndpointsChecked,
      decisionNodes: decisionOutlines.size,
      decisionPortsChecked,
      titlesChecked: titles.length,
      arrowTitleTextChecked,
    },
    failures: {
      edgeLabelCrossings: [...edgeLabelCrossings.values()],
      selfLabelCrossings: [...selfLabelCrossings.values()],
      edgeNodeCrossings: [...edgeNodeCrossings.values()],
      labelNodeOverlaps,
      arrowEndpointGaps: arrowEndpointHits,
      decisionPortIssues: decisionPortHits,
      titleCrossings: [...titleCrossings.values()],
      labelTitleOverlaps,
      titleTextOverflows: titleTextOverflowHits,
      ...(enableManufacturing ? { sourceEndpointGaps: sourceEndpointHits } : {}),
    },
    unverified: {
      arrowEndpoints: arrowEndpointUnverified,
      decisionPorts: decisionPortUnverified,
      titleTextOverflows: titleTextOverflowUnverified,
      ...(enableManufacturing ? { sourceEndpoints: sourceEndpointUnverified } : {}),
    },
    reviews: {
      collinearOverlaps: collinearOverlapReviews,
      ...(enableManufacturing
        ? {
            systemEndpointsMeasured,
            systemEndpoints: systemEndpointReviews,
            infoFlowCrossings: infoFlowCrossingReviews,
          }
        : {}),
    },
  };

  return result;
}
