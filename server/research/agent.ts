import crypto from 'node:crypto';
import type {
  GraphNode,
  ResearchReport,
  ResearchSourceRecord,
  SourceQualityTier,
} from '../../src/shared/types';
import { deriveProjectKey, MemoryDatabase } from '../memory/db';
import { KnowledgeGraphStore } from '../memory/graph';
import { retrieveHybridMemories } from '../memory/retrieval';
import { classifyResearchNeed } from './decision';
import { safeFetchPublicSource } from './extractor';
import { SearchProviderRegistry } from './providers';
import { classifySourceQuality } from './security';

const FAST_CHANGING_QUERY = /\b(latest|version|release|changelog|price|pricing|today|current|update|atual|vers[aã]o|lan[cç]amento)\b/i;
const VERSION_TOKEN_RE = /\bv?(\d+\.\d+(?:\.\d+)?)\b/gi;
const LINKABLE_ENTITY_TYPES = new Set([
  'project',
  'device',
  'application',
  'model',
  'technology',
  'tool',
]);

function computeFreshnessDays(qualityTier: SourceQualityTier, queryOrText = ''): number {
  if (FAST_CHANGING_QUERY.test(queryOrText)) return 30;
  if (qualityTier === 'official' || qualityTier === 'academic') return 90;
  return 30;
}

function computeExpiresAt(retrievedAt: string, freshnessDays: number): string {
  const baseMs = Date.parse(retrievedAt);
  const start = Number.isFinite(baseMs) ? baseMs : Date.now();
  return new Date(start + freshnessDays * 86_400_000).toISOString();
}

function isSafeExternalTarget(node: GraphNode): boolean {
  return node.privacy === 'project' || node.privacy === 'external';
}

function extractVersionNumbers(text: string): string[] {
  const found = new Set<string>();
  VERSION_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = VERSION_TOKEN_RE.exec(text)) !== null) {
    if (m[1]) found.add(m[1]);
  }
  return [...found];
}

function escapesRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentionsTerm(haystack: string, term: string): boolean {
  const clean = term.trim();
  if (clean.length < 3) return false;
  const re = new RegExp(`(?:^|[^a-z0-9])${escapesRegExp(clean)}(?:$|[^a-z0-9])`, 'i');
  return re.test(haystack);
}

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
    projectKey: row.project_key ? String(row.project_key) : null,
    freshnessDays:
      row.freshness_days !== null && row.freshness_days !== undefined
        ? Number(row.freshness_days)
        : null,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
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
    const freshnessDays =
      typeof source.freshnessDays === 'number' && Number.isFinite(source.freshnessDays) && source.freshnessDays > 0
        ? Math.round(source.freshnessDays)
        : computeFreshnessDays(source.qualityTier, `${source.title} ${source.excerpt}`);
    const expiresAt = source.expiresAt ?? computeExpiresAt(source.retrievedAt, freshnessDays);
    const projectKey = source.projectKey ?? deriveProjectKey(`${source.title} ${source.excerpt}`);

    this.db
      .prepare(
        `INSERT INTO research_sources (
          id, url, title, domain, publisher, published_at, updated_at, retrieved_at,
          provider, quality_tier, confidence, excerpt, content_text, tables_json,
          injection_flags_json, inaccessible_reason, saved_to_memory_node_id,
          project_key, freshness_days, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          inaccessible_reason = excluded.inaccessible_reason,
          project_key = COALESCE(excluded.project_key, research_sources.project_key),
          freshness_days = excluded.freshness_days,
          expires_at = excluded.expires_at`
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
        source.savedToMemoryNodeId,
        projectKey,
        freshnessDays,
        expiresAt
      );
    const saved = this.db.prepare('SELECT * FROM research_sources WHERE url = ?').get(source.url);
    return saved ? rowToSource(saved) : { ...source, projectKey, freshnessDays, expiresAt };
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

  public pruneExpiredSources(nowIso = new Date().toISOString()): number {
    const res = this.db
      .prepare(
        `DELETE FROM research_sources
         WHERE saved_to_memory_node_id IS NULL
           AND expires_at IS NOT NULL
           AND expires_at < ?`
      )
      .run(nowIso);
    return Number(res.changes);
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

  private resolveProjectAnchor(projectKey: string | null): string {
    if (projectKey === 'ender-3-v3-ke') return 'node-project-printer';
    if (projectKey === 'jarvis-android') return 'node-project-android';
    if (projectKey === 'jarvis-core') return 'node-project-jarvis';
    return 'node-agent-research';
  }

  private hasEdge(sourceId: string, targetId: string, type: string): boolean {
    const row = this.db
      .prepare(
        'SELECT 1 FROM memory_edges WHERE source_id = ? AND target_id = ? AND rel_type = ? AND is_current = 1 LIMIT 1'
      )
      .get(sourceId, targetId, type);
    return Boolean(row);
  }

  /**
   * Links an external research node to safe (`project`/`external`) graph entities mentioned in the source.
   * Never reads or links to `personal` or `sensitive` nodes.
   */
  private linkMentionedEntities(
    sourceNode: GraphNode,
    text: string,
    sourceUrl: string,
    confidence: number
  ): string[] {
    const linkedNames: string[] = [];
    const candidates = this.graph
      .listNodes({ includeOutdated: false, limit: 300 })
      .filter(
        (n) =>
          n.id !== sourceNode.id &&
          isSafeExternalTarget(n) &&
          LINKABLE_ENTITY_TYPES.has(n.entityType)
      );

    const seenIds = new Set<string>();
    for (const candidate of candidates) {
      const terms = [candidate.name, ...(candidate.aliases ?? [])];
      if (!terms.some((t) => mentionsTerm(text, t))) continue;
      if (seenIds.has(candidate.id)) continue;
      seenIds.add(candidate.id);
      if (!this.hasEdge(sourceNode.id, candidate.id, 'RELATED_TO')) {
        this.graph.createEdge({
          sourceId: sourceNode.id,
          targetId: candidate.id,
          type: 'RELATED_TO',
          confidence: Math.min(0.85, confidence),
          sourceRef: sourceUrl,
        });
      }
      linkedNames.push(candidate.name);
    }

    return linkedNames;
  }

  public saveSourceToMemory(
    sourceId: string,
    projectKey?: string | null,
    options: { createFinding?: boolean; findingSummary?: string; freshnessDays?: number } = {}
  ):
    | { ok: true; node: GraphNode; findingNode?: GraphNode; linkedEntities: string[] }
    | { ok: false; error: string } {
    const source = this.getSource(sourceId);
    if (!source) return { ok: false, error: 'Research source not found.' };

    const targetProject =
      projectKey?.trim() ||
      source.projectKey ||
      deriveProjectKey(`${source.title} ${source.excerpt}`);
    const freshnessDays =
      typeof options.freshnessDays === 'number' && options.freshnessDays > 0
        ? Math.round(options.freshnessDays)
        : source.freshnessDays ?? computeFreshnessDays(source.qualityTier, `${source.title} ${source.excerpt}`);
    const expiresAt = computeExpiresAt(source.retrievedAt, freshnessDays);

    let sourceNode = this.graph
      .listNodes({ entityType: 'source', includeOutdated: true, limit: 500 })
      .find((n) => n.properties.url === source.url);

    if (!sourceNode) {
      sourceNode = this.graph.createNode({
        entityType: 'source',
        memoryKind: targetProject ? 'project' : 'semantic',
        name: source.title.slice(0, 90),
        description:
          source.excerpt || `Retrieved from ${source.domain} on ${source.retrievedAt.slice(0, 10)}.`,
        projectKey: targetProject,
        properties: {
          url: source.url,
          domain: source.domain,
          qualityTier: source.qualityTier,
          retrievedAt: source.retrievedAt,
          publishedAt: source.publishedAt,
          expiresAt,
        },
        status: 'external_research',
        privacy: 'external',
        confidence: source.confidence,
        sources: [source.url],
        tags: ['research', source.qualityTier, source.domain, ...(targetProject ? [targetProject] : [])],
        freshnessDays,
      });
    }

    const anchorId = this.resolveProjectAnchor(targetProject);
    const anchorNode = this.graph.getNode(anchorId);
    if (anchorNode && isSafeExternalTarget(anchorNode) && !this.hasEdge(sourceNode.id, anchorId, 'SUPPORTS')) {
      this.graph.createEdge({
        sourceId: sourceNode.id,
        targetId: anchorId,
        type: 'SUPPORTS',
        confidence: source.confidence,
        sourceRef: source.url,
      });
    }

    const linkedEntities = this.linkMentionedEntities(
      sourceNode,
      `${source.title} ${source.excerpt}`,
      source.url,
      source.confidence
    );

    let findingNode: GraphNode | undefined;
    const shouldCreateFinding =
      Boolean(options.createFinding) &&
      !source.inaccessibleReason &&
      source.injectionFlags.length === 0;

    if (shouldCreateFinding) {
      const findingName = `Finding: ${source.title}`.slice(0, 90);
      const existingFinding = this.graph
        .listNodes({ entityType: 'research_finding', includeOutdated: false, limit: 500 })
        .find((n) => n.properties.sourceUrl === source.url && n.projectKey === targetProject);

      if (existingFinding) {
        findingNode = existingFinding;
      } else {
        const summary = (options.findingSummary || source.excerpt || source.title).trim().slice(0, 500);
        findingNode = this.graph.createNode({
          entityType: 'research_finding',
          memoryKind: targetProject ? 'project' : 'semantic',
          name: findingName,
          description: summary,
          projectKey: targetProject,
          properties: {
            sourceId: source.id,
            sourceUrl: source.url,
            domain: source.domain,
            qualityTier: source.qualityTier,
            expiresAt,
          },
          status: 'external_research',
          privacy: 'external',
          confidence: source.confidence,
          sources: [source.url],
          tags: ['research_finding', source.qualityTier, source.domain, ...(targetProject ? [targetProject] : [])],
          freshnessDays,
        });

        this.graph.createEdge({
          sourceId: findingNode.id,
          targetId: sourceNode.id,
          type: 'LEARNED_FROM',
          confidence: source.confidence,
          sourceRef: source.url,
        });

        if (anchorNode && isSafeExternalTarget(anchorNode)) {
          this.graph.createEdge({
            sourceId: findingNode.id,
            targetId: anchorId,
            type: 'SUPPORTS',
            confidence: source.confidence,
            sourceRef: source.url,
          });
        }
      }
    }

    this.db
      .prepare(
        'UPDATE research_sources SET saved_to_memory_node_id = ?, project_key = ?, freshness_days = ?, expires_at = ? WHERE id = ?'
      )
      .run(sourceNode.id, targetProject, freshnessDays, expiresAt, source.id);

    return { ok: true, node: sourceNode, findingNode, linkedEntities };
  }

  public unlinkSourceFromMemory(
    sourceId: string,
    deleteNode = false
  ):
    | { ok: true; unlinkedNodeId: string | null; deletedNode: boolean; deletedFindings: number }
    | { ok: false; error: string } {
    const source = this.getSource(sourceId);
    if (!source) return { ok: false, error: 'Research source not found.' };

    const linkedId = source.savedToMemoryNodeId;
    this.db
      .prepare('UPDATE research_sources SET saved_to_memory_node_id = NULL WHERE id = ?')
      .run(source.id);

    let deletedNode = false;
    let deletedFindings = 0;

    if (deleteNode && linkedId) {
      const node = this.graph.getNode(linkedId);
      // Only remove external research nodes — never delete confirmed personal/project records
      if (node && node.privacy === 'external') {
        const findingRows = this.db
          .prepare(
            `SELECT e.source_id AS id FROM memory_edges e
             JOIN memory_nodes n ON n.id = e.source_id
             WHERE e.target_id = ? AND e.rel_type = 'LEARNED_FROM'
               AND n.entity_type = 'research_finding' AND n.privacy = 'external'`
          )
          .all(linkedId) as Array<{ id: string }>;

        for (const f of findingRows) {
          if (this.graph.deleteNode(f.id)) deletedFindings += 1;
        }
        deletedNode = this.graph.deleteNode(linkedId);
      }
    }

    return { ok: true, unlinkedNodeId: linkedId, deletedNode, deletedFindings };
  }

  /**
   * Compares clean external research sources against safe (`project`/`external`) graph nodes.
   * Skips prompt-injected or inaccessible sources, and never reads or exposes `personal`/`sensitive` memory.
   */
  private compareSourcesWithMemory(
    sources: ResearchSourceRecord[],
    projectKey: string | null
  ): { warnings: string[]; recordedCount: number } {
    const warnings: string[] = [];
    let recordedCount = 0;

    const cleanSources = sources.filter(
      (s) =>
        !s.inaccessibleReason &&
        s.injectionFlags.length === 0 &&
        s.qualityTier !== 'community'
    );
    if (cleanSources.length === 0) return { warnings, recordedCount };

    const safeNodes = this.graph
      .listNodes({ includeOutdated: false, limit: 300 })
      .filter((n) => {
        if (!isSafeExternalTarget(n)) return false;
        if (n.entityType === 'source' || n.entityType === 'research_finding') return false;
        if (projectKey && n.projectKey && n.projectKey !== projectKey) return false;
        return LINKABLE_ENTITY_TYPES.has(n.entityType) || n.entityType === 'fact';
      });

    for (const src of cleanSources) {
      const text = `${src.title} ${src.excerpt}`;
      const srcVersions = extractVersionNumbers(text);
      if (srcVersions.length === 0) continue;

      for (const node of safeNodes) {
        const terms = [node.name, ...(node.aliases ?? [])];
        if (!terms.some((t) => mentionsTerm(text, t))) continue;

        const nodeVersions = extractVersionNumbers(`${node.name} ${node.description}`);
        if (nodeVersions.length === 0) continue;

        const newestSrcVer = srcVersions[0];
        if (nodeVersions.includes(newestSrcVer)) continue;

        const proposedValue = `${node.name} version ${newestSrcVer} (${src.domain})`;
        const existingDup = this.db
          .prepare(
            `SELECT 1 FROM memory_contradictions
             WHERE existing_node_id = ? AND proposed_value = ? AND status = 'open'
             LIMIT 1`
          )
          .get(node.id, proposedValue);

        const reason = `External source ${src.domain} references version ${newestSrcVer}, while stored memory "${node.name}" lists ${nodeVersions.join(', ')}. Verify before updating.`;
        warnings.push(reason);

        if (!existingDup) {
          const id = `ctr-${crypto.randomUUID().slice(0, 8)}`;
          this.db
            .prepare(
              `INSERT INTO memory_contradictions (
                id, existing_node_id, existing_value, proposed_node_id, proposed_value,
                subject_name, reason, status, detected_at, resolved_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, NULL)`
            )
            .run(
              id,
              node.id,
              node.description,
              src.savedToMemoryNodeId ?? null,
              proposedValue,
              node.name,
              reason,
              new Date().toISOString()
            );
          recordedCount += 1;

          if (src.savedToMemoryNodeId && !this.hasEdge(src.savedToMemoryNodeId, node.id, 'CONTRADICTS')) {
            this.graph.createEdge({
              sourceId: src.savedToMemoryNodeId,
              targetId: node.id,
              type: 'CONTRADICTS',
              confidence: Math.min(0.75, src.confidence),
              sourceRef: src.url,
            });
          }
        }
      }
    }

    return { warnings: [...new Set(warnings)], recordedCount };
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
   * 4) Fetches top public URLs safely (public-host guarded, prompt-injection fenced)
   * 5) Compares clean sources against safe project memory & optionally saves verified findings
   */
  public async runResearch(
    query: string,
    options: {
      fetchPages?: boolean;
      maxSources?: number;
      projectKey?: string | null;
      forceWeb?: boolean;
      autoSaveFindings?: boolean;
    } = {}
  ): Promise<ResearchReport> {
    const decision = classifyResearchNeed(query);
    const subQueries =
      decision.suggestedQueries.length > 0 ? decision.suggestedQueries : [query.trim()];
    const maxSources = Math.max(1, Math.min(8, Number(options.maxSources ?? 4)));
    const createdAt = new Date().toISOString();
    const effectiveProjectKey = options.projectKey ?? deriveProjectKey(query);

    const memoryHits = retrieveHybridMemories(this.graph, {
      query,
      agentId: 'agent-research',
      projectKey: effectiveProjectKey,
      limit: 5,
    });

    const memoryContextUsed = memoryHits.map((h) => ({
      nodeId: h.node.id,
      name: h.node.name,
      reason: h.reasons.join(', '),
    }));

    const providersUsed = new Set<string>();
    const rawHits: Array<{
      url: string;
      title: string;
      snippet: string;
      provider: ResearchSourceRecord['provider'];
      publishedAt?: string | null;
    }> = [];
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
        if (!fetched.excerpt && hit.snippet) {
          fetched.excerpt = hit.snippet;
        }
        if (fetched.title === fetched.url && hit.title) {
          fetched.title = hit.title;
        }
        if (!fetched.publishedAt && hit.publishedAt) {
          fetched.publishedAt = hit.publishedAt;
        }
        const freshnessDays = computeFreshnessDays(fetched.qualityTier, `${query} ${fetched.title}`);
        sources.push(
          this.persistSource({
            ...fetched,
            projectKey: effectiveProjectKey,
            freshnessDays,
            expiresAt: computeExpiresAt(fetched.retrievedAt, freshnessDays),
          })
        );
      } else {
        const quality = classifySourceQuality(hit.url);
        const freshnessDays = computeFreshnessDays(quality.tier, `${query} ${hit.title}`);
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
          projectKey: effectiveProjectKey,
          freshnessDays,
          expiresAt: computeExpiresAt(createdAt, freshnessDays),
        };
        sources.push(this.persistSource(rec));
      }
    }

    const verifiedFacts: ResearchReport['verifiedFacts'] = [];
    const opinions: ResearchReport['opinions'] = [];
    const conclusions: string[] = [];
    const contradictions: string[] = [];
    const savedFindings: Array<{ nodeId: string; name: string; projectKey: string | null }> = [];
    const linkedEntitiesSet = new Set<string>();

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

    // Cross-source version conflict detection across clean passages
    const versionsBySource = new Map<string, string[]>();
    for (const src of sources) {
      if (src.inaccessibleReason || src.injectionFlags.length > 0) continue;
      const matches = extractVersionNumbers(`${src.excerpt} ${src.title}`);
      if (matches.length > 0) {
        versionsBySource.set(src.domain, matches.slice(0, 3));
      }
    }
    const allVersions = [...versionsBySource.values()].flat();
    if (new Set(allVersions).size >= 3 && sources.length >= 2) {
      contradictions.push(
        `Sources mention multiple version numbers (${[...new Set(allVersions)].slice(0, 5).join(', ')}). Check publication dates before assuming which is latest.`
      );
    }

    // Research-vs-memory contradiction detection (strictly safe project/external nodes only)
    const memoryCheck = this.compareSourcesWithMemory(sources, effectiveProjectKey);
    for (const w of memoryCheck.warnings) {
      contradictions.push(w);
    }

    // Optional selective persistence of clean official/academic findings as isolated external nodes
    if (options.autoSaveFindings) {
      for (const src of sources) {
        if (src.inaccessibleReason || src.injectionFlags.length > 0) continue;
        if (src.qualityTier !== 'official' && src.qualityTier !== 'academic') continue;
        const saved = this.saveSourceToMemory(src.id, effectiveProjectKey, {
          createFinding: true,
          freshnessDays: src.freshnessDays ?? undefined,
        });
        if (saved.ok) {
          for (const name of saved.linkedEntities) linkedEntitiesSet.add(name);
          if (saved.findingNode) {
            savedFindings.push({
              nodeId: saved.findingNode.id,
              name: saved.findingNode.name,
              projectKey: saved.findingNode.projectKey,
            });
          }
          // Sync updated savedToMemoryNodeId onto in-memory report copy
          src.savedToMemoryNodeId = saved.node.id;
        }
      }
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
      savedFindings,
      memoryContradictions: memoryCheck.warnings,
      linkedEntities: [...linkedEntitiesSet],
      generatedBy: 'J.O.C.A.S.T.A. (Research Agent)',
      createdAt,
    };

    this.db
      .prepare('INSERT INTO research_reports (id, query, report_json, created_at) VALUES (?, ?, ?, ?)')
      .run(report.id, report.query, JSON.stringify(report), report.createdAt);

    return report;
  }
}
