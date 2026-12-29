import crypto from 'node:crypto';
import type {
  KeywordUsageEntry,
  SeoAuditMetrics,
  SeoAuditReport,
  SeoCompareReport,
  SeoCompetitorSnapshot,
  SeoFinding,
  SeoKeywordAnalysis,
} from '../../src/shared/contentSeoTypes';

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

const SEO_STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'your', 'have', 'more', 'will', 'about', 'what', 'when',
  'where', 'which', 'into', 'than', 'them', 'then', 'they', 'been', 'were', 'also', 'some', 'such', 'only', 'over',
  'para', 'com', 'uma', 'por', 'mais', 'como', 'mas', 'dos', 'das', 'nos', 'nas', 'que', 'sem', 'sobre', 'entre',
  'também', 'pode', 'podem', 'seja', 'esta', 'este', 'esse', 'essa', 'isso', 'aqui', 'muito', 'todos', 'todas',
  'foi', 'são', 'está', 'estão', 'ser', 'ter', 'fazer', 'seus', 'suas', 'nosso', 'nossa', 'você', 'seu', 'sua',
]);

function normalizeForMatch(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractTopTerms(plainText: string, limit = 15): Array<{ term: string; count: number; densityPct: number }> {
  const words = normalizeForMatch(plainText)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !SEO_STOPWORDS.has(w) && !/^\d+$/.test(w));
  const totalWords = Math.max(1, words.length);
  const counts = new Map<string, number>();
  for (const w of words) {
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([term, count]) => ({
      term,
      count,
      densityPct: Number(((count / totalWords) * 100).toFixed(2)),
    }));
}

/**
 * Deterministic on-page keyword usage & density analyzer over observable HTML.
 * Never fabricates search volume, keyword difficulty, CPC, or SERP rankings.
 */
export function analyzeKeywordUsage(params: {
  url?: string;
  html: string;
  keywords: string[];
}): SeoKeywordAnalysis {
  const rawHtml = String(params.html ?? '');
  const sourceUrl = String(params.url ?? '').trim() || 'https://local-draft.invalid/';
  const bodyOnlyHtml = rawHtml.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ');
  const plainText = stripTags(bodyOnlyHtml);
  const normalizedBody = normalizeForMatch(plainText);
  const words = normalizedBody ? normalizedBody.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;

  const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const normalizedTitle = normalizeForMatch(titleMatch ? stripTags(titleMatch[1]) : '');

  const metaTags = rawHtml.match(/<meta\b[^>]*>/gi) ?? [];
  let metaDescription = '';
  for (const tag of metaTags) {
    if (getAttr(tag, 'name').toLowerCase() === 'description') {
      metaDescription = getAttr(tag, 'content');
      break;
    }
  }
  const normalizedMeta = normalizeForMatch(metaDescription);

  const h1Match = rawHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const normalizedH1 = normalizeForMatch(h1Match ? stripTags(h1Match[1]) : '');

  const firstPMatch = rawHtml.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
  const normalizedFirstP = normalizeForMatch(firstPMatch ? stripTags(firstPMatch[1]) : '');

  const normalizedUrl = normalizeForMatch(sourceUrl.replace(/[-_/+]/g, ' '));

  const uniqueKeywords = [...new Set(
    (params.keywords ?? [])
      .map((k) => String(k ?? '').trim())
      .filter((k) => k.length >= 2)
  )].slice(0, 25);

  const findings: string[] = [];
  const entries: KeywordUsageEntry[] = uniqueKeywords.map((rawKw) => {
    const normKw = normalizeForMatch(rawKw);
    const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(normKw)}(?=$|[^a-z0-9])`, 'g');
    let count = 0;
    while (re.exec(normalizedBody) !== null) {
      count += 1;
    }
    const kwWordCount = Math.max(1, normKw.split(/\s+/).length);
    const densityPct = wordCount > 0 ? Number((((count * kwWordCount) / wordCount) * 100).toFixed(2)) : 0;

    const inTitle = Boolean(normKw && normalizedTitle.includes(normKw));
    const inMetaDescription = Boolean(normKw && normalizedMeta.includes(normKw));
    const inH1 = Boolean(normKw && normalizedH1.includes(normKw));
    const inUrl = Boolean(normKw && normalizedUrl.includes(normKw));
    const inFirstParagraph = Boolean(normKw && normalizedFirstP.includes(normKw));

    const status: KeywordUsageEntry['status'] =
      count === 0 ? 'missing' : densityPct > 3.5 ? 'overused' : 'optimal';

    if (status === 'missing') {
      findings.push(`Keyword "${rawKw}" was not found in the visible page text.`);
    } else if (status === 'overused') {
      findings.push(`Keyword "${rawKw}" density is high (${densityPct}%); consider reducing repetition to avoid stuffing.`);
    } else if (!inTitle && !inH1) {
      findings.push(`Keyword "${rawKw}" appears in body (${count}x) but is missing from both <title> and <h1>.`);
    }

    return {
      keyword: rawKw,
      count,
      densityPct,
      inTitle,
      inMetaDescription,
      inH1,
      inUrl,
      inFirstParagraph,
      status,
    };
  });

  return {
    sourceUrl,
    wordCount,
    keywords: entries,
    topTerms: extractTopTerms(plainText, 15),
    findings,
    limitations: [
      'On-page term counts and density only — search volume, keyword difficulty, and CPC require an external BYO API (e.g., DataForSEO) and are NOT fabricated.',
    ],
  };
}

function buildCompetitorSnapshot(url: string, html: string): SeoCompetitorSnapshot {
  const report = runDeterministicSeoAudit({ url, html });
  const topTerms = extractTopTerms(stripTags(html), 20).map((t) => t.term);
  return {
    sourceUrl: report.sourceUrl,
    observableScore: report.observableScore,
    wordCount: report.metrics.wordCount,
    h1Count: report.metrics.h1Count,
    internalLinks: report.metrics.internalLinks,
    externalLinks: report.metrics.externalLinks,
    imagesMissingAlt: report.metrics.imagesMissingAlt,
    hasMetaDescription: report.metrics.metaDescriptionLength > 0,
    hasCanonical: Boolean(report.metrics.canonicalUrl),
    topTerms,
  };
}

/**
 * Deterministic side-by-side HTML SEO comparison between a primary page and competitor pages.
 * Surfaces real observable metric deltas and frequent competitor terms missing on the primary page.
 */
export function compareSeoReports(params: {
  primary: { url: string; html: string };
  competitors: Array<{ url: string; html: string }>;
}): SeoCompareReport {
  const primary = buildCompetitorSnapshot(params.primary.url, params.primary.html);
  const competitors = params.competitors.slice(0, 5).map((c) => buildCompetitorSnapshot(c.url, c.html));

  const primaryTerms = new Set(primary.topTerms);
  const compTermFreq = new Map<string, number>();
  for (const comp of competitors) {
    for (const term of new Set(comp.topTerms)) {
      if (!primaryTerms.has(term)) {
        compTermFreq.set(term, (compTermFreq.get(term) ?? 0) + 1);
      }
    }
  }
  const keywordGaps = [...compTermFreq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 15)
    .map(([term]) => term);

  const advantages: string[] = [];
  const gaps: string[] = [];

  if (competitors.length > 0) {
    const avgScore = competitors.reduce((acc, c) => acc + c.observableScore, 0) / competitors.length;
    const avgWords = competitors.reduce((acc, c) => acc + c.wordCount, 0) / competitors.length;
    const avgInternal = competitors.reduce((acc, c) => acc + c.internalLinks, 0) / competitors.length;

    if (primary.observableScore >= avgScore) {
      advantages.push(`Observable HTML score (${primary.observableScore}) meets or beats competitor average (${avgScore.toFixed(1)}).`);
    } else {
      gaps.push(`Observable HTML score (${primary.observableScore}) trails competitor average (${avgScore.toFixed(1)}).`);
    }

    if (primary.wordCount < avgWords * 0.7) {
      gaps.push(`Lower word count (${primary.wordCount}) vs competitor average (${Math.round(avgWords)}).`);
    } else if (primary.wordCount > avgWords * 1.1) {
      advantages.push(`More comprehensive text volume (${primary.wordCount} words vs ${Math.round(avgWords)} avg).`);
    }

    if (primary.internalLinks < avgInternal && avgInternal >= 2) {
      gaps.push(`Fewer internal links (${primary.internalLinks}) vs competitor average (${avgInternal.toFixed(1)}).`);
    }

    if (primary.imagesMissingAlt > 0) {
      gaps.push(`${primary.imagesMissingAlt} image(s) missing alt text on primary page.`);
    }
    if (!primary.hasMetaDescription) {
      gaps.push('Primary page is missing a meta description.');
    }
    if (!primary.hasCanonical) {
      gaps.push('Primary page is missing a canonical URL.');
    }
  }

  return {
    primary,
    competitors,
    keywordGaps,
    advantages,
    gaps,
    limitations: [
      'Comparison uses only observable static HTML metrics and extracted body terms.',
      'Domain authority, backlink counts, live SERP positions, and organic traffic require optional paid external APIs (e.g., BYO DataForSEO) and are NOT fabricated.',
    ],
  };
}

