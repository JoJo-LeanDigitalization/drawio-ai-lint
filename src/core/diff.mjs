/**
 * Read-only structural topology diff for draw.io (.drawio / .xml) files.
 * Zero external dependencies — uses only Node.js built-in modules.
 *
 * Compares edges, anchors, routing styles, waypoints, and label placements
 * between a draft and a saved diagram to catch silent editor re-routing or
 * accidental connection loss.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

const ROUTE_STYLE = new Set([
  'edgeStyle',
  'elbow',
  'orthogonal',
  'noEdgeStyle',
  'curved',
  'rounded',
]);

const LABEL_STYLE = new Set([
  'align',
  'verticalAlign',
  'labelPosition',
  'verticalLabelPosition',
  'spacing',
  'spacingTop',
  'spacingBottom',
  'spacingLeft',
  'spacingRight',
]);

/**
 * Minimal, standards-compliant XML tree parser sufficient for draw.io mxfile/mxGraphModel.
 */
function decodeXmlEntities(str) {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function parseAttributes(raw) {
  const attrs = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = attrRe.exec(raw)) !== null) {
    attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

export function parseXml(xmlText) {
  const cleaned = xmlText
    .replace(/^\uFEFF/, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '');

  const root = { tag: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  const tokenRe = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let match;

  while ((match = tokenRe.exec(cleaned)) !== null) {
    const [, closing, tagName, rawAttrs, selfClosing, textChunk] = match;
    if (textChunk !== undefined) {
      stack[stack.length - 1].text += decodeXmlEntities(textChunk);
      continue;
    }
    if (closing) {
      if (stack.length <= 1 || stack[stack.length - 1].tag !== tagName) {
        throw new Error(`Malformed XML: unexpected closing tag </${tagName}>`);
      }
      stack.pop();
      continue;
    }
    const node = {
      tag: tagName,
      attrs: parseAttributes(rawAttrs || ''),
      children: [],
      text: '',
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (stack.length !== 1) {
    throw new Error(`Malformed XML: unclosed tag <${stack[stack.length - 1].tag}>`);
  }
  const docEl = root.children[0];
  if (!docEl) {
    throw new Error('Empty XML document');
  }
  return docEl;
}

function inflateDiagramPayload(encodedText) {
  const compact = encodedText.replace(/\s+/g, '');
  if (!compact) {
    throw new Error('Empty compressed diagram payload');
  }
  const rawBuffer = Buffer.from(compact, 'base64');
  const inflated = zlib.inflateRawSync(rawBuffer).toString('utf-8');
  return decodeURIComponent(inflated);
}

export function extractGraphPages(xmlText, fileLabel = 'diagram') {
  const doc = parseXml(xmlText);
  if (doc.tag === 'mxGraphModel') {
    return [{ name: 'Page-1', model: doc }];
  }
  if (doc.tag !== 'mxfile') {
    throw new Error(`${fileLabel} is not a valid draw.io mxfile or mxGraphModel`);
  }
  const diagrams = doc.children.filter(c => c.tag === 'diagram');
  if (!diagrams.length) {
    throw new Error(`${fileLabel} contains no <diagram> pages`);
  }
  return diagrams.map((diagram, index) => {
    let model = diagram.children.find(c => c.tag === 'mxGraphModel');
    if (!model) {
      const innerXml = inflateDiagramPayload(diagram.text || '');
      model = parseXml(innerXml);
    }
    if (model.tag !== 'mxGraphModel') {
      throw new Error(`${fileLabel} page ${index + 1} does not contain an <mxGraphModel>`);
    }
    return {
      name: diagram.attrs.name || `Page-${index + 1}`,
      model,
    };
  });
}

function parseStyleString(styleStr = '') {
  const result = {};
  for (const part of styleStr.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      result[part.slice(0, eq)] = part.slice(eq + 1);
    }
  }
  return result;
}

function normalizeGeometryAttrs(node) {
  if (node.tag !== 'mxGeometry' && node.tag !== 'mxPoint') {
    return { ...node.attrs };
  }
  const out = {};
  for (const [k, v] of Object.entries(node.attrs)) {
    // mxCodec omits default zero coordinates when saving a graph.
    if ((k === 'x' || k === 'y') && /^[+-]?0+(?:\.0*)?$/.test(v)) continue;
    out[k] = v;
  }
  return out;
}

function serializeGeometry(node) {
  if (!node) return null;
  return {
    tag: node.tag,
    attrs: normalizeGeometryAttrs(node),
    children: node.children.map(serializeGeometry),
  };
}

function pickKeys(obj, predicate) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (predicate(k, v)) out[k] = v;
  }
  return out;
}

function extractEdges(model) {
  const root = model.children.find(c => c.tag === 'root');
  if (!root) {
    throw new Error('mxGraphModel is missing <root>');
  }
  const cells = new Map();
  const childrenByParent = new Map();

  for (const item of root.children) {
    const cell = item.tag === 'mxCell' ? item : item.children.find(c => c.tag === 'mxCell');
    if (!cell) continue;
    const id = cell.attrs.id || item.attrs.id;
    if (!id || cells.has(id)) {
      throw new Error(`Missing or duplicate cell id: ${id}`);
    }
    const value = cell.attrs.value ?? item.attrs.label ?? '';
    cells.set(id, { cell, value });
    const parentId = cell.attrs.parent;
    if (parentId) {
      if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, []);
      childrenByParent.get(parentId).push({ id, cell, value });
    }
  }

  const mapped = {};
  for (const [id, { cell, value }] of cells.entries()) {
    if (cell.attrs.edge !== '1') continue;
    const edgeStyle = parseStyleString(cell.attrs.style);
    const geom = cell.children.find(c => c.tag === 'mxGeometry') || null;
    const anchors = pickKeys(edgeStyle, k => k.startsWith('entry') || k.startsWith('exit'));
    const routeStyle = pickKeys(edgeStyle, k => ROUTE_STYLE.has(k));
    const points = geom
      ? geom.children
          .filter(c => ['sourcePoint', 'targetPoint', 'points'].includes(c.attrs.as))
          .map(serializeGeometry)
      : [];

    const geomAttrs = geom ? normalizeGeometryAttrs(geom) : {};
    const labelPos = pickKeys(geomAttrs, k => ['x', 'y', 'relative'].includes(k));
    const offsetNode = geom?.children.find(c => c.tag === 'mxPoint' && c.attrs.as === 'offset');
    if (offsetNode) {
      labelPos.offset = normalizeGeometryAttrs(offsetNode);
    }

    const childLabels = {};
    for (const child of childrenByParent.get(id) || []) {
      if (!child.value.trim()) continue;
      childLabels[child.id] = {
        text: child.value,
        geometry: serializeGeometry(child.cell.children.find(c => c.tag === 'mxGeometry') || null),
        alignment: pickKeys(parseStyleString(child.cell.attrs.style), k => LABEL_STYLE.has(k)),
      };
    }

    mapped[id] = {
      endpoints: [cell.attrs.parent ?? null, cell.attrs.source ?? null, cell.attrs.target ?? null],
      anchors,
      routeStyle,
      waypoints: points,
      label: {
        text: value,
        position: value ? labelPos : {},
        alignment: value ? pickKeys(edgeStyle, k => LABEL_STYLE.has(k)) : {},
        childLabels,
      },
    };
  }
  return mapped;
}

function stableEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function compareDiagramXml(beforeXml, afterXml, beforeName = 'before', afterName = 'after') {
  const leftPages = extractGraphPages(beforeXml, beforeName).map(p => ({
    name: p.name,
    edges: extractEdges(p.model),
  }));
  const rightPages = extractGraphPages(afterXml, afterName).map(p => ({
    name: p.name,
    edges: extractEdges(p.model),
  }));

  if (leftPages.length !== rightPages.length) {
    throw new Error(`Page count changed from ${leftPages.length} to ${rightPages.length}`);
  }

  const pages = [];
  let totalNeedsReview = 0;

  for (let i = 0; i < leftPages.length; i++) {
    const left = leftPages[i].edges;
    const right = rightPages[i].edges;
    const allIds = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
    const changes = [];

    for (const edgeId of allIds) {
      const prior = left[edgeId];
      const actual = right[edgeId];
      if (!prior || !actual) {
        changes.push({
          edge: edgeId,
          needsReview: true,
          change: prior ? 'removed' : 'added',
        });
        totalNeedsReview++;
        continue;
      }

      const diff = {};
      for (const key of Object.keys(prior)) {
        if (!stableEqual(prior[key], actual[key])) {
          diff[key] = { before: prior[key], after: actual[key] };
        }
      }

      if (Object.keys(diff).length > 0) {
        const lbl = prior.label;
        const hadFixedLayout = Boolean(
          Object.keys(prior.anchors).length ||
            prior.waypoints.length ||
            lbl.text ||
            Object.keys(lbl.childLabels).length
        );
        const onlyAutoRoute = Object.keys(diff).every(k => k === 'routeStyle' || k === 'waypoints');
        const needsReview = hadFixedLayout || !onlyAutoRoute;
        if (needsReview) totalNeedsReview++;
        changes.push({
          edge: edgeId,
          needsReview,
          diff,
        });
      }
    }

    pages.push({
      page: i + 1,
      name: rightPages[i].name,
      beforeEdgeCount: Object.keys(left).length,
      afterEdgeCount: Object.keys(right).length,
      changes,
    });
  }

  return {
    before: beforeName,
    after: afterName,
    needsReviewCount: totalNeedsReview,
    pages,
  };
}

export async function compareDiagramFiles(beforePath, afterPath) {
  const [beforeXml, afterXml] = await Promise.all([
    fs.readFile(beforePath, 'utf-8'),
    fs.readFile(afterPath, 'utf-8'),
  ]);
  return compareDiagramXml(beforeXml, afterXml, path.basename(beforePath), path.basename(afterPath));
}
