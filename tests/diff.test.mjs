import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { compareDiagramFiles, compareDiagramXml } from '../src/core/diff.mjs';
import { evaluateExitCode } from '../src/runners/editor-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('diff returns 0 review items for identical files', async () => {
  const fixed = path.join(rootDir, 'examples/fixed-output.drawio');
  const report = await compareDiagramFiles(fixed, fixed);
  assert.equal(report.needsReviewCount, 0);
  assert.equal(report.pages.length, 1);
  assert.equal(report.pages[0].changes.length, 0);
});

test('diff flags anchor, route, and added edge changes between broken and fixed examples', async () => {
  const broken = path.join(rootDir, 'examples/broken-ai-output.drawio');
  const fixed = path.join(rootDir, 'examples/fixed-output.drawio');
  const report = await compareDiagramFiles(broken, fixed);
  assert.ok(report.needsReviewCount > 0, 'Expected review items for modified edges');
  const page = report.pages[0];
  const addedLog = page.changes.find(c => c.edge === 'e_log');
  assert.equal(addedLog?.change, 'added');
  assert.equal(addedLog?.needsReview, true);
});

test('diff supports compressed (deflate + base64 + URI-encoded) draw.io diagram pages', () => {
  const modelXml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="a" value="A" vertex="1" parent="1"><mxGeometry x="0" y="0" width="80" height="40" as="geometry"/></mxCell><mxCell id="b" value="B" vertex="1" parent="1"><mxGeometry x="200" y="0" width="80" height="40" as="geometry"/></mxCell><mxCell id="e1" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell></root></mxGraphModel>`;
  const compressed = zlib.deflateRawSync(Buffer.from(encodeURIComponent(modelXml), 'utf-8')).toString('base64');
  const wrapped = `<mxfile><diagram id="p1" name="Compressed">${compressed}</diagram></mxfile>`;

  const report = compareDiagramXml(wrapped, modelXml, 'compressed.drawio', 'raw.xml');
  assert.equal(report.needsReviewCount, 0);
  assert.equal(report.pages[0].beforeEdgeCount, 1);
  assert.equal(report.pages[0].afterEdgeCount, 1);
});

test('evaluateExitCode maps clean/failure/unverified pages to 0/1/2', () => {
  const emptyPage = {
    stats: { withoutVisiblePaths: 0 },
    failures: {
      edgeLabelCrossings: [],
      selfLabelCrossings: [],
      edgeNodeCrossings: [],
      labelNodeOverlaps: [],
      arrowEndpointGaps: [],
      decisionPortIssues: [],
      titleCrossings: [],
      labelTitleOverlaps: [],
      titleTextOverflows: [],
    },
    unverified: {
      arrowEndpoints: [],
      decisionPorts: [],
      titleTextOverflows: [],
    },
  };

  assert.equal(evaluateExitCode([emptyPage]), 0);
  assert.equal(
    evaluateExitCode([
      {
        ...emptyPage,
        failures: { ...emptyPage.failures, edgeNodeCrossings: [{ crossingEdge: 'e1', node: 'n2' }] },
      },
    ]),
    1
  );
  assert.equal(
    evaluateExitCode([
      {
        ...emptyPage,
        unverified: { ...emptyPage.unverified, decisionPorts: [{ edge: 'e1', node: 'd1' }] },
      },
    ]),
    2
  );
});
