/**
 * Playwright runner that loads any .drawio file into standard draw.io
 * (embed.diagrams.net or a local draw.io URL) and executes inspectRenderedPage.
 */

import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { inspectRenderedPage } from '../core/inspect-page.mjs';

const DEFAULT_EMBED_URL =
  'https://embed.diagrams.net/?embed=1&proto=json&spin=1&ui=kennedy&noSaveBtn=1&noExitBtn=1&libraries=0';

function loadPlaywright() {
  const candidates = [
    process.env.DRAWIO_PLAYWRIGHT_MODULE,
    'playwright',
    'playwright-core',
  ].filter(Boolean);

  const requireFromCwd = createRequire(path.join(process.cwd(), 'package.json'));
  const requireFromHere = createRequire(import.meta.url);

  for (const mod of candidates) {
    for (const req of [requireFromCwd, requireFromHere]) {
      try {
        const loaded = req(mod);
        if (loaded?.chromium) return loaded;
      } catch {
        // try next
      }
    }
  }
  throw new Error(
    'Playwright not found. Install it (`npm i -D playwright && npx playwright install chromium`) or set DRAWIO_PLAYWRIGHT_MODULE.'
  );
}

async function findEditorFrame(page, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      try {
        if (await frame.locator('.geDiagramContainer svg').count()) {
          return frame;
        }
      } catch {
        // frame navigating
      }
    }
    await page.waitForTimeout(200);
  }
  throw new Error('Timed out waiting for draw.io SVG canvas (.geDiagramContainer svg)');
}

async function captureEditorUi(page, frame) {
  await frame.evaluate(() => {
    if (window.__drawioAiLintUi) return;
    if (typeof EditorUi === 'undefined') {
      throw new Error('EditorUi global is not available in this draw.io frame');
    }
    const orig = EditorUi.prototype.getSelectionState;
    EditorUi.prototype.getSelectionState = function (...args) {
      window.__drawioAiLintUi = this;
      return orig.apply(this, args);
    };
  });

  const canvas = frame.locator('.geDiagramContainer');
  await canvas.click({ button: 'right', position: { x: 24, y: 24 } });
  await page.keyboard.press('Escape');
  await frame.waitForFunction(() => Boolean(window.__drawioAiLintUi), null, { timeout: 10000 });
}

export function evaluateExitCode(pages) {
  const hasUnverified = pages.some(
    p =>
      p.stats.withoutVisiblePaths > 0 ||
      p.unverified.arrowEndpoints.length > 0 ||
      p.unverified.decisionPorts.length > 0 ||
      (p.unverified.sourceEndpoints?.length || 0) > 0
  );
  if (hasUnverified) return 2;

  const hasFailures = pages.some(
    p =>
      p.failures.edgeLabelCrossings.length > 0 ||
      p.failures.selfLabelCrossings.length > 0 ||
      p.failures.edgeNodeCrossings.length > 0 ||
      p.failures.labelNodeOverlaps.length > 0 ||
      p.failures.arrowEndpointGaps.length > 0 ||
      p.failures.decisionPortIssues.length > 0 ||
      p.failures.titleCrossings.length > 0 ||
      p.failures.labelTitleOverlaps.length > 0 ||
      p.failures.titleTextOverflows.length > 0 ||
      (p.failures.sourceEndpointGaps?.length || 0) > 0
  );
  return hasFailures ? 1 : 0;
}

export async function auditDrawioLayout(filePath, options = {}) {
  const {
    editorUrl = process.env.DRAWIO_EDITOR_URL || DEFAULT_EMBED_URL,
    preset = 'generic',
    includeTitles = false,
    screenshotDir = null,
    timeoutMs = 30000,
    chromiumPath = process.env.DRAWIO_CHROMIUM || undefined,
  } = options;

  const absFile = path.resolve(filePath);
  const xmlText = await fs.readFile(absFile, 'utf-8');
  const { chromium } = loadPlaywright();

  const embedTarget = editorUrl.includes('proto=json')
    ? editorUrl
    : `${editorUrl}${editorUrl.includes('?') ? '&' : '?'}embed=1&proto=json&spin=1`;

  const hostHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;}</style></head>
<body>
<iframe id="editor" src=${JSON.stringify(embedTarget)}></iframe>
<script>
  window.__drawioLoaded = false;
  window.__drawioXml = ${JSON.stringify(xmlText)};
  window.addEventListener('message', (evt) => {
    let msg;
    try { msg = typeof evt.data === 'string' ? JSON.parse(evt.data) : evt.data; } catch { return; }
    if (!msg || !msg.event) return;
    if (msg.event === 'init') {
      const iframe = document.getElementById('editor');
      iframe.contentWindow.postMessage(JSON.stringify({
        action: 'load',
        xml: window.__drawioXml,
        autosave: 0
      }), '*');
    } else if (msg.event === 'load') {
      window.__drawioLoaded = true;
    }
  });
</script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(hostHtml);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  let browser;
  try {
    const proxyServer = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
    const proxyBypass = process.env.NO_PROXY || process.env.no_proxy || '127.0.0.1,localhost,::1';
    const launchOpts = { executablePath: chromiumPath };
    if (proxyServer && !editorUrl.startsWith('http://127.0.0.1') && !editorUrl.startsWith('http://localhost')) {
      launchOpts.proxy = { server: proxyServer, bypass: proxyBypass };
    }
    browser = await chromium.launch(launchOpts);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });

    // Wait for draw.io embed protocol load completion
    await page.waitForFunction(() => window.__drawioLoaded === true, null, { timeout: timeoutMs });

    const frame = await findEditorFrame(page, timeoutMs);
    await captureEditorUi(page, frame);

    const pageCount = await frame.evaluate(() => {
      const ui = window.__drawioAiLintUi;
      return ui.pages?.length || 1;
    });

    if (screenshotDir) {
      await fs.mkdir(screenshotDir, { recursive: true });
    }

    const pages = [];
    for (let i = 0; i < pageCount; i++) {
      const pageName = await frame.evaluate(index => {
        const ui = window.__drawioAiLintUi;
        if (ui.pages?.length) {
          const target = ui.pages[index];
          if (ui.currentPage !== target) ui.selectPage(target, true);
          return target.getName() || `Page-${index + 1}`;
        }
        return 'Page-1';
      }, i);

      await frame.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(150);

      const audit = await frame.evaluate(inspectRenderedPage, { includeTitles, preset });
      const pageReport = { page: i + 1, name: pageName, ...audit };

      if (screenshotDir) {
        const safeBase = path.basename(absFile, path.extname(absFile));
        const safeName = pageName.replace(/[^a-zA-Z0-9_-]+/g, '_');
        const outPng = path.join(screenshotDir, `${safeBase}-p${i + 1}-${safeName}.png`);
        const canvasEl = frame.locator('.geDiagramContainer');
        await canvasEl.screenshot({ path: outPng });
        pageReport.screenshot = outPng;
      }

      pages.push(pageReport);
    }

    const exitCode = evaluateExitCode(pages);
    return {
      file: path.basename(absFile),
      preset,
      includeTitles,
      exitCode,
      pages,
    };
  } finally {
    await browser?.close();
    server.close();
  }
}
