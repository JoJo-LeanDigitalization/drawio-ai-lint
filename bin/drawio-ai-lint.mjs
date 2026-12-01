#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareDiagramFiles } from '../src/core/diff.mjs';
import { auditDrawioLayout } from '../src/runners/editor-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function printHelp() {
  console.log(`drawio-ai-lint — Rendered-state layout auditor & topology diff for AI-generated draw.io diagrams

Usage:
  drawio-ai-lint layout <file.drawio> [options]
  drawio-ai-lint diff <before.drawio> <after.drawio> [--json]

Layout Options:
  --url <editorUrl>        Custom draw.io URL (default: https://embed.diagrams.net/...)
  --preset <name>          Rule preset: "generic" (default) | "manufacturing"
  --include-titles         Also audit stage/branch/note titles and arrow title text overflow
  --screenshot <dir>       Save rendered PNG screenshots per page to <dir>
  --timeout <ms>           Browser load timeout in milliseconds (default: 30000)
  --json                   Print full machine-readable JSON report

Exit Codes:
  0  Passed (no automatic failures; review hints may still exist)
  1  Failed (layout collisions, dangling arrows, off-tip decision ports, or topology review needed)
  2  Incomplete / error (unverified elements, missing browser, or malformed file)
`);
}

function parseFlags(args) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === '--help' || token === '-h') {
      flags.help = true;
    } else if (token === '--version' || token === '-v') {
      flags.version = true;
    } else if (token === '--json') {
      flags.json = true;
    } else if (token === '--include-titles') {
      flags.includeTitles = true;
    } else if (['--url', '--preset', '--screenshot', '--timeout'].includes(token)) {
      const next = args[++i];
      if (!next) throw new Error(`Missing value for ${token}`);
      flags[token.slice(2)] = next;
    } else if (token.startsWith('--')) {
      throw new Error(`Unknown option: ${token}`);
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function formatLayoutSummary(report) {
  const lines = [];
  const status = report.exitCode === 0 ? 'PASS' : report.exitCode === 1 ? 'FAIL' : 'ERROR';
  lines.push(`[${status}] ${report.file} (preset: ${report.preset})`);
  for (const p of report.pages) {
    lines.push(
      `  Page ${p.page} (${p.name}): ${p.stats.edges} edges, ${p.stats.labels} labels, ${p.stats.decisionNodes} decision nodes`
    );
    const failureEntries = Object.entries(p.failures).filter(([, list]) => Array.isArray(list) && list.length > 0);
    if (!failureEntries.length) {
      lines.push('    ✓ No layout collisions or endpoint errors detected');
    } else {
      for (const [category, items] of failureEntries) {
        lines.push(`    ✗ ${category}: ${items.length}`);
        for (const item of items.slice(0, 5)) {
          lines.push(`      - ${JSON.stringify(item)}`);
        }
        if (items.length > 5) {
          lines.push(`      ... and ${items.length - 5} more (use --json for full details)`);
        }
      }
    }
    if (p.reviews.collinearOverlaps.length) {
      lines.push(`    ! review collinearOverlaps: ${p.reviews.collinearOverlaps.length}`);
    }
    if (p.screenshot) {
      lines.push(`    screenshot: ${p.screenshot}`);
    }
  }
  return lines.join('\n');
}

function formatDiffSummary(report) {
  const lines = [];
  const status = report.needsReviewCount === 0 ? 'PASS' : 'REVIEW';
  lines.push(`[${status}] diff ${report.before} -> ${report.after} (${report.needsReviewCount} edge(s) need review)`);
  for (const p of report.pages) {
    lines.push(`  Page ${p.page} (${p.name}): ${p.beforeEdgeCount} -> ${p.afterEdgeCount} edges`);
    if (!p.changes.length) {
      lines.push('    ✓ Identical edge topology and labels');
    } else {
      for (const ch of p.changes) {
        const tag = ch.needsReview ? '✗ REVIEW' : '~ auto-route';
        const detail = ch.change ? ch.change : Object.keys(ch.diff).join(', ');
        lines.push(`    ${tag} edge=${ch.edge} (${detail})`);
      }
    }
  }
  return lines.join('\n');
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { positionals, flags } = parseFlags(rest);

  if (!command || command === '--help' || command === '-h' || flags.help) {
    printHelp();
    return 0;
  }

  if (command === '--version' || command === '-v' || flags.version) {
    const pkg = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'package.json'), 'utf-8'));
    console.log(pkg.version);
    return 0;
  }

  if (command === 'diff') {
    const [beforeFile, afterFile] = positionals;
    if (!beforeFile || !afterFile) {
      throw new Error('Usage: drawio-ai-lint diff <before.drawio> <after.drawio> [--json]');
    }
    const report = await compareDiagramFiles(beforeFile, afterFile);
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatDiffSummary(report));
    }
    return report.needsReviewCount > 0 ? 1 : 0;
  }

  if (command === 'layout') {
    const [targetFile] = positionals;
    if (!targetFile) {
      throw new Error('Usage: drawio-ai-lint layout <file.drawio> [options]');
    }
    const preset = flags.preset || 'generic';
    if (!['generic', 'manufacturing'].includes(preset)) {
      throw new Error(`Invalid preset "${preset}". Expected "generic" or "manufacturing".`);
    }
    const report = await auditDrawioLayout(targetFile, {
      editorUrl: flags.url,
      preset,
      includeTitles: Boolean(flags.includeTitles),
      screenshotDir: flags.screenshot,
      timeoutMs: flags.timeout ? Number(flags.timeout) : 30000,
    });
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatLayoutSummary(report));
    }
    return report.exitCode;
  }

  throw new Error(`Unknown command: ${command}. Run with --help for usage.`);
}

main()
  .then(code => {
    process.exitCode = code;
  })
  .catch(err => {
    console.error(`Error: ${err.message}`);
    process.exitCode = 2;
  });
