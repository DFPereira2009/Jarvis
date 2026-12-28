import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { flagOutdatedSources } from './content-ai';
import { ContentStore, renderMarkdownToSafeHtml } from './content-store';
import { runDeterministicSeoAudit } from './seo-auditor';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-content-test-'));
}

test('runDeterministicSeoAudit detects HTML SEO issues and never fabricates unavailable metrics', () => {
  const html = `
    <html>
      <head>
        <meta name="robots" content="noindex, follow">
      </head>
      <body>
        <img src="/a.png">
        <p>This exact paragraph is repeated verbatim to trigger duplicate content detection in the static HTML audit.</p>
        <p>This exact paragraph is repeated verbatim to trigger duplicate content detection in the static HTML audit.</p>
        <a href="/local">Local</a>
        <a href="https://external.example.org">External</a>
      </body>
    </html>
  `;
  const report = runDeterministicSeoAudit({
    url: 'https://example.com/test-page',
    html,
    fetchLatencyMs: 42,
  });

  assert.equal(report.metrics.titleLength, 0);
  assert.equal(report.metrics.metaDescriptionLength, 0);
  assert.equal(report.metrics.h1Count, 0);
  assert.equal(report.metrics.imagesMissingAlt, 1);
  assert.equal(report.metrics.indexableObservable, false);
  assert.equal(report.metrics.internalLinks, 1);
  assert.equal(report.metrics.externalLinks, 1);
  assert.ok(report.metrics.duplicateParagraphs >= 1);

  // Strictly honest markers — never fabricate external API metrics
  assert.equal(report.metrics.backlinksCount, 'unavailable_requires_external_api');
  assert.equal(report.metrics.organicTrafficEstimate, 'unavailable_requires_external_api');
  assert.equal(report.metrics.coreWebVitalsFieldData, 'unavailable_requires_external_api');

  const ids = new Set(report.findings.map((f) => f.id));
  assert.ok(ids.has('title-missing'));
  assert.ok(ids.has('meta-desc-missing'));
  assert.ok(ids.has('h1-missing'));
  assert.ok(ids.has('img-alt-missing'));
});

test('renderMarkdownToSafeHtml escapes raw HTML and scripts safely', () => {
  const html = renderMarkdownToSafeHtml(
    '# Heading <script>alert(1)</script>\n\nHello "world" & <b>bold</b>',
    'Title <img src=x onerror=alert(1)>'
  );
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('<img '), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('flagOutdatedSources flags sources older than maxAgeDays', () => {
  const oldDate = new Date(Date.now() - 400 * 86_400_000).toISOString();
  const freshDate = new Date(Date.now() - 10 * 86_400_000).toISOString();
  const flagged = flagOutdatedSources(
    [
      { title: 'Old', url: 'https://old.example.com', snippet: 'Old snippet', publishedAt: oldDate },
      { title: 'Fresh', url: 'https://fresh.example.com', snippet: 'Fresh snippet', publishedAt: freshDate },
      { title: 'Undated', url: 'https://undated.example.com', snippet: 'No date' },
    ],
    365
  );
  assert.deepEqual(flagged, ['https://old.example.com']);
});

test('ContentStore persists assets, records versions, and exports safe HTML/Markdown', () => {
  const dir = makeTempDir();
  try {
    const store = new ContentStore(dir);
    assert.ok(store.getSnapshot().templates.length >= 3);
    const asset = store.createAsset({
      title: 'Local AI Guide',
      type: 'article',
      language: 'pt-PT',
      body: '## Intro\n\nContent with <script>evil()</script>',
    });
    const updated = store.updateAsset(asset.id, { body: '## Intro\n\nUpdated safe body.' });
    assert.ok(updated);
    assert.ok(updated.versions.length >= 1);

    const htmlOut = store.exportAsset(asset.id, 'html');
    assert.equal(htmlOut.ok, true);
    if (htmlOut.ok) {
      assert.ok(htmlOut.content.includes('<!doctype html>'));
    }

    const reloaded = new ContentStore(dir);
    assert.equal(reloaded.getSnapshot().assets.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
