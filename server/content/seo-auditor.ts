import crypto from 'node:crypto';
import type { SeoAuditMetrics, SeoAuditReport, SeoFinding } from '../../src/shared/contentSeoTypes';

function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function getAttr(tag: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = tag.match(re);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
}

/**
 * Deterministic technical SEO audit over real observable HTML.
 * NEVER fabricates traffic, backlink counts, domain authority, or Core Web Vitals field scores.
 */
export function runDeterministicSeoAudit(params: {
  url: string;
  html: string;
  fetchLatencyMs?: number | null;
}): SeoAuditReport {
  const rawHtml = String(params.html ?? '');
  const sourceUrl = String(params.url ?? '').trim() || 'https://example.invalid/';
  const findings: SeoFinding[] = [];
  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(sourceUrl);
  } catch {
    parsedUrl = null;
  }

  // Title
  const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : '';
  if (!title) {
    findings.push({
      id: 'title-missing',
      category: 'title',
      severity: 'critical',
      message: 'Missing <title> tag.',
      recommendation: 'Add a unique, descriptive <title> between 30 and 60 characters.',
    });
  } else if (title.length < 30 || title.length > 65) {
    findings.push({
      id: 'title-length',
      category: 'title',
      severity: 'warning',
      message: `Title length is ${title.length} characters (recommended: 30–65).`,
      recommendation: 'Tighten or expand the title so it displays cleanly in search results without truncation.',
      evidence: title.slice(0, 120),
    });
  }

  // Meta tags
  const metaTags = rawHtml.match(/<meta\b[^>]*>/gi) ?? [];
  let metaDescription = '';
  let robotsMeta: string | null = null;
  let hasViewportMeta = false;
  for (const tag of metaTags) {
    const name = getAttr(tag, 'name').toLowerCase();
    const content = getAttr(tag, 'content');
    if (name === 'description' && !metaDescription) metaDescription = content;
    if (name === 'robots') robotsMeta = content;
    if (name === 'viewport') hasViewportMeta = true;
  }

  if (!metaDescription) {
    findings.push({
      id: 'meta-desc-missing',
      category: 'meta_description',
      severity: 'warning',
      message: 'Missing meta description.',
      recommendation: 'Add a concise <meta name="description"> summarizing the page value (120–160 characters).',
    });
  } else if (metaDescription.length < 70 || metaDescription.length > 165) {
    findings.push({
      id: 'meta-desc-length',
      category: 'meta_description',
      severity: 'info',
      message: `Meta description length is ${metaDescription.length} characters (recommended: 70–165).`,
      recommendation: 'Adjust length so snippets remain clear and informative.',
      evidence: metaDescription.slice(0, 180),
    });
  }

  // Canonical
  const linkTags = rawHtml.match(/<link\b[^>]*>/gi) ?? [];
  let canonicalUrl: string | null = null;
  for (const tag of linkTags) {
    if (getAttr(tag, 'rel').toLowerCase() === 'canonical') {
      canonicalUrl = getAttr(tag, 'href') || null;
      break;
    }
  }
  if (!canonicalUrl) {
    findings.push({
      id: 'canonical-missing',
      category: 'indexability',
      severity: 'info',
      message: 'No canonical link tag found.',
      recommendation: 'Add <link rel="canonical" href="..."> to prevent duplicate URL ambiguity.',
    });
  }

  const indexableObservable = !(robotsMeta && /\bnoindex\b/i.test(robotsMeta));
  if (!indexableObservable) {
    findings.push({
      id: 'robots-noindex',
      category: 'indexability',
      severity: 'critical',
      message: `Page declares noindex (${robotsMeta}).`,
      recommendation: 'Remove noindex if this page should be indexed by search engines.',
      evidence: robotsMeta || undefined,
    });
  }

  // Headings
  const headingCounts: SeoAuditMetrics['headingCounts'] = { h1: 0, h2: 0, h3: 0, h4: 0, h5: 0, h6: 0 };
  const headingMatches = [...rawHtml.matchAll(/<(h[1-6])\b[^>]*>/gi)];
  let prevLevel = 0;
  let headingHierarchyIssues = 0;
  for (const m of headingMatches) {
    const tag = m[1].toLowerCase() as keyof typeof headingCounts;
    const lvl = parseInt(tag[1], 10);
    headingCounts[tag] += 1;
    if (prevLevel > 0 && lvl > prevLevel + 1) {
      headingHierarchyIssues += 1;
    }
    prevLevel = lvl;
  }
  if (headingCounts.h1 === 0) {
    findings.push({
      id: 'h1-missing',
      category: 'headings',
      severity: 'warning',
      message: 'No <h1> heading detected.',
      recommendation: 'Include a single clear <h1> describing the primary topic of the page.',
    });
  } else if (headingCounts.h1 > 1) {
    findings.push({
      id: 'h1-multiple',
      category: 'headings',
      severity: 'info',
      message: `Multiple <h1> tags found (${headingCounts.h1}).`,
      recommendation: 'Prefer one primary <h1> and structure subsections with <h2>–<h4>.',
    });
  }
  if (headingHierarchyIssues > 0) {
    findings.push({
      id: 'heading-skip',
      category: 'headings',
      severity: 'info',
      message: `Detected ${headingHierarchyIssues} skipped heading level(s) (e.g., H1 → H3).`,
      recommendation: 'Follow sequential heading levels for accessibility and semantic clarity.',
    });
  }

  // Links
  const anchors = rawHtml.match(/<a\b[^>]*>/gi) ?? [];
  let internalLinks = 0;
  let externalLinks = 0;
  for (const a of anchors) {
    const href = getAttr(a, 'href');
    if (!href || href.startsWith('#') || /^javascript:/i.test(href) || /^mailto:/i.test(href)) continue;
    try {
      const target = parsedUrl ? new URL(href, parsedUrl) : new URL(href);
      if (parsedUrl && target.hostname.toLowerCase() === parsedUrl.hostname.toLowerCase()) {
        internalLinks += 1;
      } else {
        externalLinks += 1;
      }
    } catch {
      internalLinks += 1;
    }
  }
  if (anchors.length > 0 && internalLinks === 0) {
    findings.push({
      id: 'links-no-internal',
      category: 'links',
      severity: 'info',
      message: 'No internal links detected on the page.',
      recommendation: 'Add contextual internal links to related pages to aid discovery.',
    });
  }

  // Images
  const imgs = rawHtml.match(/<img\b[^>]*>/gi) ?? [];
  let imagesMissingAlt = 0;
  for (const img of imgs) {
    const alt = getAttr(img, 'alt');
    if (!alt) imagesMissingAlt += 1;
  }
  if (imagesMissingAlt > 0) {
    findings.push({
      id: 'img-alt-missing',
      category: 'images',
      severity: 'warning',
      message: `${imagesMissingAlt} of ${imgs.length} image(s) are missing descriptive alt text.`,
      recommendation: 'Add meaningful alt attributes (or empty decorative alt="" deliberately) for accessibility and image SEO.',
    });
  }

  // URL structure
  const urlLength = sourceUrl.length;
  const urlHasQueryParams = Boolean(parsedUrl && parsedUrl.search.length > 0);
  if (urlLength > 115) {
    findings.push({
      id: 'url-length',
      category: 'url',
      severity: 'info',
      message: `URL is ${urlLength} characters long.`,
      recommendation: 'Keep canonical URLs concise and readable using hyphenated keywords.',
    });
  }

  // Word count & duplicate paragraphs
  const paragraphs = [...rawHtml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((m) => stripTags(m[1]))
    .filter((t) => t.length >= 40);
  const paraSeen = new Map<string, number>();
  for (const p of paragraphs) {
    const key = p.toLowerCase();
    paraSeen.set(key, (paraSeen.get(key) ?? 0) + 1);
  }
  const duplicateParagraphs = [...paraSeen.values()].filter((c) => c > 1).reduce((a, b) => a + (b - 1), 0);
  if (duplicateParagraphs > 0) {
    findings.push({
      id: 'duplicate-paragraphs',
      category: 'duplicate_content',
      severity: 'warning',
      message: `Detected ${duplicateParagraphs} repeated paragraph(s) inside the HTML body.`,
      recommendation: 'Consolidate or rewrite duplicate copy blocks so each section adds unique information.',
    });
  }

  const plainText = stripTags(rawHtml);
  const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;
  const estimatedReadingMinutes = wordCount > 0 ? Math.max(1, Math.round(wordCount / 220)) : 0;

  // Observable performance hints only
  const htmlBytes = Buffer.byteLength(rawHtml, 'utf-8');
  if (!hasViewportMeta) {
    findings.push({
      id: 'viewport-missing',
      category: 'performance',
      severity: 'warning',
      message: 'Missing <meta name="viewport"> tag.',
      recommendation: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> for mobile usability.',
    });
  }
  if (typeof params.fetchLatencyMs === 'number' && params.fetchLatencyMs > 1500) {
    findings.push({
      id: 'ttfb-slow',
      category: 'performance',
      severity: 'info',
      message: `Observed HTML fetch latency was ${params.fetchLatencyMs} ms.`,
      recommendation: 'Review server response caching or CDN latency (note: single fetch is indicative, not a lab benchmark).',
    });
  }

  // Transparent deduction-based observable score (strictly from DOM checks above)
  let score = 100;
  for (const f of findings) {
    if (f.severity === 'critical') score -= 22;
    else if (f.severity === 'warning') score -= 9;
    else score -= 3;
  }
  const observableScore = Math.max(0, Math.min(100, score));

  return {
    id: `seo-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    sourceUrl,
    auditedAt: new Date().toISOString(),
    observableScore,
    metrics: {
      title,
      titleLength: title.length,
      metaDescription,
      metaDescriptionLength: metaDescription.length,
      canonicalUrl,
      robotsMeta,
      indexableObservable,
      h1Count: headingCounts.h1,
      headingCounts,
      headingHierarchyIssues,
      totalLinks: internalLinks + externalLinks,
      internalLinks,
      externalLinks,
      totalImages: imgs.length,
      imagesMissingAlt,
      wordCount,
      estimatedReadingMinutes,
      duplicateParagraphs,
      urlLength,
      urlHasQueryParams,
      hasViewportMeta,
      htmlBytes,
      fetchLatencyMs: typeof params.fetchLatencyMs === 'number' ? Math.round(params.fetchLatencyMs) : null,
      backlinksCount: 'unavailable_requires_external_api',
      organicTrafficEstimate: 'unavailable_requires_external_api',
      coreWebVitalsFieldData: 'unavailable_requires_external_api',
    },
    findings,
    limitations: [
      'Score reflects observable static HTML checks only — it does not guarantee search rankings.',
      'Backlinks, domain authority, organic traffic, and Core Web Vitals field data require external APIs (e.g., Search Console / CrUX) and are intentionally NOT fabricated.',
      'JavaScript-rendered client-side content may differ from static HTML fetched directly.',
    ],
  };
}
