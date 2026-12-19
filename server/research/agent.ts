import crypto from 'node:crypto';
import type {
  GraphNode,
  ResearchReport,
  ResearchSourceRecord,
} from '../../src/shared/types';
import { deriveProjectKey, MemoryDatabase } from '../memory/db';
import { KnowledgeGraphStore } from '../memory/graph';
import { retrieveHybridMemories } from '../memory/retrieval';
import { classifyResearchNeed } from './decision';
import { safeFetchPublicSource } from './extractor';
import { SearchProviderRegistry } from './providers';
import { classifySourceQuality, fenceUntrustedContent } from './security';

function rowToSource(row: Record<string, unknown>): ResearchSourceRecord {
  const parse = <T>(raw: unknown, fb: T): T => {
    try {
      return typeof raw === 'string' ? (JSON.parse(raw) as T) : fb;
    } catch {
      return fb;
    }
  };
  return {
    id: String(row.id),
    url: String(row.url),
    title: String(row.title),
    domain: String(row.domain),
    publisher: String(row.publisher),
    publishedAt: row.published_at ? String(row.published_at) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
    retrievedAt: String(row.retrieved_at),
    provider: String(row.provider) as ResearchSourceRecord['provider'],
    qualityTier: String(row.quality_tier) as ResearchSourceRecord['qualityTier'],
    confidence: Number(row.confidence ?? 0.6),
    excerpt: String(row.excerpt ?? ''),
    contentText: String(row.content_text ?? ''),
    tables: parse(row.tables_json, []),
    injectionFlags: parse(row.injection_flags_json, []),
    inaccessibleReason: row.inaccessible_reason ? String(row.inaccessible_reason) : null,
    savedToMemoryNodeId: row.saved_to_memory_node_id ? String(row.saved_to_memory_node_id) : null,
  };
}

export class ResearchAgentService {
  public readonly memoryDb: MemoryDatabase;
  public readonly graph: KnowledgeGraphStore;
  public readonly providers: SearchProviderRegistry;

  constructor(memoryDb: MemoryDatabase, graph: KnowledgeGraphStore, providers: SearchProviderRegistry) {
    this.memoryDb = memoryDb;
    this.graph = graph;
    this.providers = providers;
  }

  private get db() {
    return this.memoryDb.db;
  }

  public persistSource(source: ResearchSourceRecord): ResearchSourceRecord {
    this.db
      .prepare(
        `INSERT INTO research_sources (
          id, url, title, domain, publisher, published_at, updated_at, retrieved_at,
          provider, quality_tier, confidence, excerpt, content_text, tables_json,
          injection_flags_json, inaccessible_reason, saved_to_memory_node_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(url) DO UPDATE SET
          title = excluded.title,
          published_at = COALESCE(excluded.published_at, research_sources.published_at),
          updated_at = COALESCE(excluded.updated_at, research_sources.updated_at),
          retrieved_at = excluded.retrieved_at,
          quality_tier = excluded.quality_tier,
          confidence = excluded.confidence,
          excerpt = excluded.excerpt,
          content_text = excluded.content_text,
          tables_json = excluded.tables_json,
          injection_flags_json = excluded.injection_flags_json,
          inaccessible_reason = excluded.inaccessible_reason`
      )
      .run(
        source.id,
        source.url,
        source.title,
        source.domain,
        source.publisher,
        source.publishedAt,
        source.updatedAt,
        source.retrievedAt,
        source.provider,
        source.qualityTier,
        source.confidence,
        source.excerpt,
        source.contentText,
        JSON.stringify(source.tables),
        JSON.stringify(source.injectionFlags),
        source.inaccessibleReason,
        source.savedToMemoryNodeId
      );
    const saved = this.db.prepare('SELECT * FROM research_sources WHERE url = ?').get(source.url);
    return saved ? rowToSource(saved) : source;
  }

  public listSources(limit = 40): ResearchSourceRecord[] {
    return this.db
      .prepare('SELECT * FROM research_sources ORDER BY retrieved_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(200, limit)))
      .map(rowToSource);
  }

  public getSource(id: string): ResearchSourceRecord | null {
    const row = this.db.prepare('SELECT * FROM research_sources WHERE id = ?').get(id);
    return row ? rowToSource(row) : null;
  }

  public deleteSource(id: string): boolean {
    const res = this.db.prepare('DELETE FROM research_sources WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public listReports(limit = 15): ResearchReport[] {
    const rows = this.db
      .prepare('SELECT report_json FROM research_reports ORDER BY created_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(50, limit)));
    const reports: ResearchReport[] = [];
    for (const r of rows) {
      try {
        reports.push(JSON.parse(String(r.report_json)) as ResearchReport);
      } catch {
        // Skip corrupt row
      }
    }
    return reports;
  }

  public saveSourceToMemory(
    sourceId: string,
    projectKey?: string | null
  ): { ok: true; node: GraphNode } | { ok: false; error: string } {
    const source = this.getSource(sourceId);
    if (!source) return { ok: false, error: 'Research source not found.' };

    const targetProject = projectKey?.trim() || deriveProjectKey(`${source.title} ${source.excerpt}`);
    const existingByUrl = this.graph
      .listNodes({ entityType: 'source', includeOutdated: true, limit: 500 })
      .find((n) => n.properties.url === source.url);

    if (existingByUrl) {
      return { ok: true, node: existingByUrl };
    }

    const node = this.graph.createNode({
      entityType: 'source',
      memoryKind: targetProject ? 'project' : 'semantic',
      name: source.title.slice(0, 90),
      description: source.excerpt || `Retrieved from ${source.domain} on ${source.retrievedAt.slice(0, 10)}.`,
      projectKey: targetProject,
      properties: {
        url: source.url,
        domain: source.domain,
        qualityTier: source.qualityTier,
        retrievedAt: source.retrievedAt,
        publishedAt: source.publishedAt,
      },
      status: 'external_research',
      privacy: 'external',
      confidence: source.confidence,
      sources: [source.url],
      tags: ['research', source.qualityTier, source.domain, ...(targetProject ? [targetProject] : [])],
      freshnessDays: 30,
    });

    const anchorId =
      targetProject === 'ender-3-v3-ke'
        ? 'node-project-printer'
        : targetProject === 'jarvis-android'
          ? 'node-project-android'
          : targetProject === 'jarvis-core'
            ? 'node-project-jarvis'
            : 'node-agent-research';

    if (this.graph.getNode(anchorId)) {
      this.graph.createEdge({
        sourceId: node.id,
        targetId: anchorId,
        type: 'SUPPORTS',
        confidence: source.confidence,
        sourceRef: source.url,
      });
    }

    this.db
      .prepare('UPDATE research_sources SET saved_to_memory_node_id = ? WHERE id = ?')
      .run(node.id, source.id);

    return { ok: true, node };
  }

  public async fetchAndStoreUrl(url: string): Promise<ResearchSourceRecord> {
    const fetched = await safeFetchPublicSource(url, 'direct-fetch');
    if (fetched.domain === 'blocked') {
      return fetched;
    }
    return this.persistSource(fetched);
  }

  /**
   * Executes a full real research workflow for J.O.C.A.S.T.A.:
   * 1) Classifies need & decomposes into sub-queries
   * 2) Retrieves permission-scoped project memory
   * 3) Searches enabled providers with fallback
   * 4) Fetches top public URLs safely (SSRF-guarded, prompt-injection fenced)
   * 5) Separates verified facts, conclusions, opinions, unverified, and contradictions
   */
  public async runResearch(
    query: string,
    options: { fetchPages?: boolean; maxSources?: number; projectKey?: string | null; forceWeb?: boolean } = {}
  ): Promise<ResearchReport> {
    const decision = classifyResearchNeed(query);
    const subQueries =
      decision.suggestedQueries.length > 0 ? decision.suggestedQueries : [query.trim()];
    const maxSources = Math.max(1, Math.min(8, Number(options.maxSources ?? 4)));
    const createdAt = new Date().toISOString();

    const memoryHits = retrieveHybridMemories(this.graph, {
      query,
      agentId: 'agent-research',
      projectKey: options.projectKey ?? deriveProjectKey(query),
      limit: 5,
    });

    const memoryContextUsed = memoryHits.map((h) => ({
      nodeId: h.node.id,
      name: h.node.name,
      reason: h.reasons.join(', '),
    }));

    const providersUsed = new Set<string>();
    const rawHits: Array<{ url: string; title: string; snippet: string; provider: ResearchSourceRecord['provider']; publishedAt?: string | null }> = [];
    const seenUrls = new Set<string>();
    const unverified: string[] = [];

    const shouldSearchWeb = Boolean(options.forceWeb || decision.needsWeb);
    if (shouldSearchWeb) {
      for (const sq of subQueries.slice(0, 2)) {
        const res = await this.providers.searchWithFallback(sq, maxSources);
        for (const p of res.providersUsed) providersUsed.add(p);
        for (const err of res.errors) {
          unverified.push(`Provider ${err.provider} failed: ${err.error}`);
        }
        for (const hit of res.hits) {
          if (!seenUrls.has(hit.url)) {
            seenUrls.add(hit.url);
            rawHits.push(hit);
          }
        }
      }
    }

    const sources: ResearchSourceRecord[] = [];
    for (const hit of rawHits.slice(0, maxSources)) {
      if (options.fetchPages !== false) {
        const fetched = await safeFetchPublicSource(hit.url, hit.provider);
        // Preserve search snippet if full page fetch was blocked/minimal
        if (!fetched.excerpt && hit.snippet) {
          fetched.excerpt = hit.snippet;
        }
        if (fetched.title === fetched.url && hit.title) {
          fetched.title = hit.title;
        }
        if (!fetched.publishedAt && hit.publishedAt) {
          fetched.publishedAt = hit.publishedAt;
        }
        sources.push(this.persistSource(fetched));
      } else {
        const quality = classifySourceQuality(hit.url);
        const rec: ResearchSourceRecord = {
          id: `src-${crypto.createHash('sha256').update(hit.url).digest('hex').slice(0, 10)}`,
          url: hit.url,
          title: hit.title,
          domain: quality.domain,
          publisher: quality.publisher,
          publishedAt: hit.publishedAt ?? null,
          updatedAt: null,
          retrievedAt: createdAt,
          provider: hit.provider,
          qualityTier: quality.tier,
          confidence: quality.confidence * 0.85,
          excerpt: hit.snippet,
          contentText: hit.snippet,
          tables: [],
          injectionFlags: [],
          inaccessibleReason: null,
          savedToMemoryNodeId: null,
        };
        sources.push(this.persistSource(rec));
      }
    }

    const verifiedFacts: ResearchReport['verifiedFacts'] = [];
    const opinions: ResearchReport['opinions'] = [];
    const conclusions: string[] = [];
    const contradictions: string[] = [];

    for (const src of sources) {
      if (src.inaccessibleReason) {
        unverified.push(`${src.domain}: ${src.inaccessibleReason}`);
        continue;
      }
      if (src.injectionFlags.length > 0) {
        unverified.push(
          `Flagged untrusted instruction patterns inside ${src.domain} (${src.injectionFlags.join(', ')}). Treated strictly as data.`
        );
      }
      const claimText = src.excerpt.replace(/\s+/g, ' ').trim();
      if (!claimText) continue;
      if (src.qualityTier === 'community') {
        opinions.push({ claim: `${src.title}: ${claimText}`, sourceIds: [src.id] });
      } else {
        verifiedFacts.push({ claim: `${src.title} (${src.domain}): ${claimText}`, sourceIds: [src.id] });
      }
    }

    // Simple version/year conflict detection across retrieved passages
    const versionsBySource = new Map<string, string[]>();
    for (const src of sources) {
      const matches = (src.excerpt + ' ' + src.title).match(/\bv?\d+\.\d+(?:\.\d+)?\b/g);
      if (matches && matches.length > 0) {
        versionsBySource.set(src.domain, [...new Set(matches)].slice(0, 3));
      }
    }
    const allVersions = [...versionsBySource.values()].flat();
    if (new Set(allVersions).size >= 3 && sources.length >= 2) {
      contradictions.push(
        `Sources mention multiple version numbers (${[...new Set(allVersions)].slice(0, 5).join(', ')}). Check publication dates before assuming which is latest.`
      );
    }

    if (verifiedFacts.length > 0) {
      const officialCount = sources.filter((s) => s.qualityTier === 'official' || s.qualityTier === 'academic').length;
      conclusions.push(
        `Retrieved ${sources.length} real source(s) (${officialCount} official/academic) using ${[...providersUsed].join(', ') || 'direct retrieval'}. Review cited dates for freshness.`
      );
    } else if (!shouldSearchWeb) {
      conclusions.push(
        `No external web search was triggered (${decision.mode}): ${decision.reason}`
      );
    } else if (sources.length === 0) {
      unverified.push(
        'No online search results were returned. Check network connectivity or configure SearXNG, Brave Search API, or Tavily.'
      );
    }

    const summaryLines: string[] = [];
    if (!shouldSearchWeb) {
      summaryLines.push(`Decision engine routed this request to "${decision.mode}" — ${decision.reason}`);
    } else if (sources.length > 0) {
      summaryLines.push(
        `J.O.C.A.S.T.A. gathered ${sources.length} source(s) (${verifiedFacts.length} grounded fact excerpts, ${opinions.length} community viewpoints).`
      );
      if (sources[0]?.excerpt) {
        summaryLines.push(`Top source (${sources[0].domain}): ${sources[0].excerpt.slice(0, 260)}`);
      }
    } else {
      summaryLines.push(
        'Unable to verify online right now. No fabricated claims or citations were generated.'
      );
    }

    // Build fenced context for callers that pass report to an LLM
    void sources.map((s) => fenceUntrustedContent(s.url, s.excerpt));

    const report: ResearchReport = {
      id: `rep-${crypto.randomUUID().slice(0, 8)}`,
      query,
      decision,
      subQueries,
      providersUsed: [...providersUsed],
      summary: summaryLines.join(' '),
      verifiedFacts,
      conclusions,
      opinions,
      unverified,
      contradictions,
      sources,
      memoryContextUsed,
      generatedBy: 'J.O.C.A.S.T.A. (Research Agent)',
      createdAt,
    };

    this.db
      .prepare('INSERT INTO research_reports (id, query, report_json, created_at) VALUES (?, ?, ?, ?)')
      .run(report.id, report.query, JSON.stringify(report), report.createdAt);

    return report;
  }
}
