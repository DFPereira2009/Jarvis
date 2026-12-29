export type SeoSeverity = 'critical' | 'warning' | 'info';

export interface SeoFinding {
  id: string;
  category:
    | 'title'
    | 'meta_description'
    | 'headings'
    | 'links'
    | 'images'
    | 'url'
    | 'indexability'
    | 'duplicate_content'
    | 'performance';
  severity: SeoSeverity;
  message: string;
  recommendation: string;
  evidence?: string;
}

export interface SeoAuditMetrics {
  title: string;
  titleLength: number;
  metaDescription: string;
  metaDescriptionLength: number;
  canonicalUrl: string | null;
  robotsMeta: string | null;
  indexableObservable: boolean;
  h1Count: number;
  headingCounts: Record<'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6', number>;
  headingHierarchyIssues: number;
  totalLinks: number;
  internalLinks: number;
  externalLinks: number;
  totalImages: number;
  imagesMissingAlt: number;
  wordCount: number;
  estimatedReadingMinutes: number;
  duplicateParagraphs: number;
  urlLength: number;
  urlHasQueryParams: boolean;
  hasViewportMeta: boolean;
  htmlBytes: number;
  fetchLatencyMs: number | null;
  backlinksCount: 'unavailable_requires_external_api';
  organicTrafficEstimate: 'unavailable_requires_external_api';
  coreWebVitalsFieldData: 'unavailable_requires_external_api';
}

export interface SeoAuditReport {
  id: string;
  sourceUrl: string;
  auditedAt: string;
  /** Strictly computed from observable HTML checks only; never claims external ranking metrics. */
  observableScore: number;
  metrics: SeoAuditMetrics;
  findings: SeoFinding[];
  limitations: string[];
}

export type ContentAssetType =
  | 'article'
  | 'social_post'
  | 'product_description'
  | 'website_copy'
  | 'seo_brief'
  | 'research_report';

export type ContentPublishStatus = 'draft' | 'review' | 'ready' | 'published';

export interface ContentVersion {
  id: string;
  savedAt: string;
  title: string;
  body: string;
  metaDescription: string;
}

export interface ContentProject {
  id: string;
  name: string;
  client?: string;
  description?: string;
  language: 'pt-PT' | 'en';
  createdAt: string;
  updatedAt: string;
}

export interface ContentAsset {
  id: string;
  projectId: string;
  type: ContentAssetType;
  language: 'pt-PT' | 'en';
  title: string;
  metaDescription: string;
  keywords: string[];
  outline: string[];
  body: string;
  status: ContentPublishStatus;
  sources: Array<{ title: string; url: string; publishedAt?: string; outdated?: boolean }>;
  versions: ContentVersion[];
  linkedDocumentId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContentTemplate {
  id: string;
  name: string;
  type: ContentAssetType;
  language: 'pt-PT' | 'en';
  description: string;
  outline: string[];
  bodyTemplate: string;
}

export interface ContentStoreData {
  schemaVersion: 1;
  projects: ContentProject[];
  assets: ContentAsset[];
  templates: ContentTemplate[];
  audits: SeoAuditReport[];
  updatedAt: string;
}

export interface ContentAiGenerateResponse {
  ok: boolean;
  title?: string;
  metaDescription?: string;
  outline?: string[];
  body?: string;
  keywords?: string[];
  providerId?: string;
  modelId?: string;
  error?: string;
}

export interface ResearchSynthesisReport {
  topic: string;
  sourcesCount: number;
  outdatedSources: string[];
  citationsMarkdown: string;
  summary: string;
  contradictionsNote: string;
  providerId?: string;
  modelId?: string;
  usedAi: boolean;
}

export interface ContentAiSynthesizeResponse {
  ok: boolean;
  report?: ResearchSynthesisReport;
  documentId?: string;
  error?: string;
}

export interface KeywordUsageEntry {
  keyword: string;
  count: number;
  densityPct: number;
  inTitle: boolean;
  inMetaDescription: boolean;
  inH1: boolean;
  inUrl: boolean;
  inFirstParagraph: boolean;
  status: 'optimal' | 'missing' | 'overused';
}

export interface SeoKeywordAnalysis {
  sourceUrl: string;
  wordCount: number;
  keywords: KeywordUsageEntry[];
  topTerms: Array<{ term: string; count: number; densityPct: number }>;
  findings: string[];
  limitations: string[];
}

export interface SeoCompetitorSnapshot {
  sourceUrl: string;
  observableScore: number;
  wordCount: number;
  h1Count: number;
  internalLinks: number;
  externalLinks: number;
  imagesMissingAlt: number;
  hasMetaDescription: boolean;
  hasCanonical: boolean;
  topTerms: string[];
}

export interface SeoCompareReport {
  primary: SeoCompetitorSnapshot;
  competitors: SeoCompetitorSnapshot[];
  keywordGaps: string[];
  advantages: string[];
  gaps: string[];
  limitations: string[];
}

